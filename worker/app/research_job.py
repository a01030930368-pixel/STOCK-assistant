"""종목 정보 수집 일정. 뉴스는 1시간, 실적·재무는 12시간마다 모읍니다."""
import logging
import threading
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx
import psycopg

from . import ai, calendar, db, dividends, experts, news_ai, prices, research, statements, translate
from .config import Config

log = logging.getLogger("worker")

KST = ZoneInfo("Asia/Seoul")
NEWS_EVERY = timedelta(hours=1)
FUNDAMENTALS_EVERY = timedelta(hours=12)
PRICE_RETRY = timedelta(hours=1)
CODES_EVERY = timedelta(days=1)
SUMMARY_MAX = 1000  # 번역 주소에 넣을 수 있게 긴 요약은 잘라서 옮깁니다


class ResearchJob:
    def __init__(self, cfg: Config, http: httpx.Client, kiwoom=None):
        self.cfg = cfg
        self.http = http
        self.kiwoom = kiwoom
        self.last_news: datetime | None = None
        self.last_fundamentals: datetime | None = None
        self.dart_codes: dict[str, str] = {}
        self.sec_ciks: dict[str, int] = {}
        self.codes_at: datetime | None = None
        self.tried_prices: dict[str, datetime] = {}
        self.ir_seen: dict = {}
        self.tried_study: set[str] = set()
        self._news_thread: threading.Thread | None = None

    @property
    def user_agent(self) -> str:
        return f"STOCK-assistant {self.cfg.sec_contact_email}"

    def run(self, conn: psycopg.Connection, now: datetime | None = None) -> None:
        now = now or datetime.now(timezone.utc)
        if self.last_news is None or now - self.last_news >= NEWS_EVERY:
            self.last_news = now
            self._news_in_background(conn, now)
        if self.last_fundamentals is None or now - self.last_fundamentals >= FUNDAMENTALS_EVERY:
            self.last_fundamentals = now
            self._refresh_codes(now)
            self._fundamentals(conn, now)
            self.tried_study.update(t for t, _, _ in db.study_unresearched(conn) + db.study_peers_unresearched(conn))
            self._calendar(conn, now)
            self._dividends(conn, now)
            self._prices(conn, now)
        self._new_prices(conn, now)
        self._new_study(conn, now)
        # 잔고가 비어 있을 때(키움 조회 전) 지우면 안 되므로, 잔고를 받아 온 뒤에만 정리합니다.
        if db.balance_synced(conn):
            db.prune_calendar(conn)

    def _news_in_background(self, conn: psycopg.Connection, now: datetime) -> None:
        """뉴스·AI 요약·전문가 의견은 몇 분씩 걸려요. 따로 돌려서 공시 알림·브리핑 같은 다른 일이 밀리지 않게 해요.
        DB 연결은 따로 열어요(한 연결을 두 줄이 같이 쓰면 안 돼요). 지난번 것이 아직 돌고 있으면 이번은 건너뛰어요."""
        url = getattr(self.cfg, "database_url", "")
        if not url:
            self._news(conn, now)
            return
        if self._news_thread and self._news_thread.is_alive():
            return

        def work():
            try:
                with psycopg.connect(url, autocommit=True, options="-c timezone=Asia/Seoul") as own:
                    self._news(own, now)
            except Exception:
                log.exception("뉴스 수집 실패, 다음 시간에 다시 해요")

        self._news_thread = threading.Thread(target=work, name="news", daemon=True)
        self._news_thread.start()

    def _try(self, what: str, fn) -> None:
        # 한 종목·한 출처가 실패해도 나머지는 계속 모읍니다.
        try:
            fn()
        except Exception as e:
            log.warning("%s 실패: %s", what, e)

    def _news(self, conn: psycopg.Connection, now: datetime) -> None:
        c = self.cfg
        for ticker, name, market in db.watched_stocks(conn):
            if market == "KR" and c.naver_client_id and c.naver_client_secret:
                self._try(f"{name} 뉴스", lambda: db.save_news(
                    conn, research.naver_news(ticker, name, c.naver_client_id, c.naver_client_secret, self.http)))
            elif market == "KR":
                # 네이버 키가 없으면 키 없이 쓰는 구글 뉴스로 가져옵니다.
                self._try(f"{name} 뉴스", lambda: db.save_news(conn, research.google_news(ticker, name, self.http)))
            elif market == "US":
                if c.finnhub_api_key:
                    self._try(f"{ticker} 뉴스", lambda: db.save_news(
                        conn, research.finnhub_news(ticker, c.finnhub_api_key, now.date(), self.http)))
                # 키움이 주는 한글 이름(예: 아이온큐)으로 국내 언론 기사도 같이 찾습니다.
                if not translate.needs_translation(name):
                    self._try(f"{name} 국내 기사", lambda: db.save_news(conn, research.google_news(ticker, name, self.http)))
        self._try("오래된 뉴스 정리", lambda: db.prune_news(conn))
        self._translate(conn)
        # 진짜 기사 주소(번역 창에서 열리게)와 한국어 3줄 요약·중요 표시
        self._try("뉴스 진짜 주소 찾기", lambda: news_ai.resolve_urls(conn, self.http))
        key, model, ask = ai.text_asker(self.cfg)
        self._try("뉴스 요약", lambda: news_ai.summarize(conn, self.http, ask, key, model, now))
        # 전문가 탭(투자의견·목표가·리포트·찬성 vs 걱정): 하루 한 번씩, 한 시간에 몇 종목만
        self._try("전문가 의견", lambda: experts.refresh(conn, self.http, getattr(self.cfg, "finnhub_api_key", ""), ask, key, model, now))

    def _translate(self, conn: psycopg.Connection) -> None:
        # 한글이 든 글(국내 기사)은 원문을 그대로 한국어로 둡니다.
        for ticker, url, title, title_ko, summary, summary_ko in db.untranslated_news(conn):
            try:
                title_ko = title_ko or self._korean(title)
                summary_ko = summary_ko or (self._korean(summary[:SUMMARY_MAX]) if summary else None)
            except Exception as e:
                log.warning("뉴스 번역 실패, 다음 시간에 다시 합니다: %s", e)
                return
            db.save_korean(conn, ticker, url, title_ko, summary_ko)

    def _korean(self, text: str) -> str:
        return translate.to_korean(text, self.http) if translate.needs_translation(text) else text

    def _prices(self, conn: psycopg.Connection, now: datetime) -> None:
        # 차트용 1년치 일봉 종가를 12시간마다 다시 받아 빈 날을 채웁니다.
        base = now.astimezone(KST).strftime("%Y%m%d")
        for ticker, name, market in db.watched_stocks(conn):
            if market == "KR" and self.kiwoom:
                self._try(f"{name} 일봉", lambda: db.save_prices(conn, ticker, self.kiwoom.kr_daily(ticker, base)))
            elif market == "US":
                self._try(f"{ticker} 일봉", lambda: db.save_prices(conn, ticker, prices.us_daily(ticker, self.http)))

    def _new_prices(self, conn: psycopg.Connection, now: datetime) -> None:
        # 새로 넣은 관심종목이나 일봉이 며칠 밀린 종목은 12시간을 기다리지 않고 바로 받아 차트를 최신으로 맞춥니다.
        # 실패하거나 받아도 그대로면(상장 폐지 등) 한 시간 뒤에 다시 해 봅니다.
        base = now.astimezone(KST).strftime("%Y%m%d")
        for ticker, name, market in db.unpriced_stocks(conn):
            last = self.tried_prices.get(ticker)
            if last is not None and now - last < PRICE_RETRY:
                continue
            self.tried_prices[ticker] = now
            if market == "KR" and self.kiwoom:
                self._try(f"{name} 일봉", lambda: db.save_prices(conn, ticker, self.kiwoom.kr_daily(ticker, base)))
            elif market == "US":
                self._try(f"{ticker} 일봉", lambda: db.save_prices(conn, ticker, prices.us_daily(ticker, self.http)))

    def _calendar(self, conn: psycopg.Connection, now: datetime) -> None:
        today = now.date()
        self._try("휴장일", lambda: db.save_calendar(conn, "holiday", calendar.holiday_events(today)))
        self._try("금리 결정·만기일", lambda: db.save_calendar(conn, "policy", calendar.policy_events(today)))
        if self.cfg.fred_api_key:
            self._try("미국 경제지표 일정", lambda: db.save_calendar(
                conn, "economic", calendar.fred_release_events(self.cfg.fred_api_key, today, self.http)))
        for ticker, name, market in db.watched_stocks(conn):
            if market == "KR" and self.cfg.dart_api_key and (corp := self.dart_codes.get(ticker)):
                self._try(f"{name} 실적 일정", lambda: db.save_calendar(conn, "earnings", research.dart_ir_earnings(
                    ticker, name, corp, self.cfg.dart_api_key, today, self.http, self.ir_seen), ticker))
            elif market == "US" and self.cfg.finnhub_api_key:
                self._try(f"{ticker} 실적 일정", lambda: db.save_calendar(
                    conn, "earnings", calendar.finnhub_earnings_calendar(ticker, name, self.cfg.finnhub_api_key, today, self.http), ticker))

    def _dividends(self, conn: psycopg.Connection, now: datetime) -> None:
        # 보유 종목마다 배당 기록을 받고, 다음 배당락(발표됐거나 예상)을 일정에 넣습니다.
        today = now.astimezone(KST).date()
        for ticker, name, market, qty in db.held_quantities(conn):
            def one():
                history = dividends.yahoo_dividends(ticker, market, self.http)
                db.save_dividends(conn, ticker, history)
                event = dividends.dividend_event(ticker, name, market, qty, history, today)
                db.save_calendar(conn, "dividend", [event] if event else [], ticker)
            self._try(f"{name} 배당", one)

    def _refresh_codes(self, now: datetime) -> None:
        if self.codes_at and now - self.codes_at < CODES_EVERY:
            return
        if self.cfg.dart_api_key:
            self._try("DART 고유번호", lambda: setattr(self, "dart_codes", research.dart_corp_codes(self.cfg.dart_api_key, self.http)))
        if self.cfg.sec_contact_email:
            self._try("SEC 티커 목록", lambda: setattr(self, "sec_ciks", research.sec_ciks(self.user_agent, self.http)))
        self.codes_at = now

    def _new_study(self, conn: psycopg.Connection, now: datetime) -> None:
        # 기업 공부 노트를 새로 만들면 재무·실적·비교 기업 재무를 바로 모아 ③④ 칸이 채워지게 해요. 종목마다 한 번만.
        fresh = [s for s in db.study_unresearched(conn) if s[0] not in self.tried_study]
        peers = [s for s in db.study_peers_unresearched(conn) if s[0] not in self.tried_study]
        if not fresh and not peers:
            return
        self.tried_study.update(s[0] for s in fresh + peers)
        self._refresh_codes(now)
        if fresh:
            self._fundamentals(conn, now, fresh)
        if peers:
            self._fundamentals(conn, now, [], peers)

    def _fundamentals(self, conn: psycopg.Connection, now: datetime, only: list | None = None, only_peers: list | None = None) -> None:
        c = self.cfg
        today = now.date()
        watched = db.watched_stocks(conn) if only is None else only
        for ticker, name, market in watched:
            if market == "KR" and (corp := self.dart_codes.get(ticker)):
                self._try(f"{name} 실적 공시", lambda: db.save_earnings(
                    conn, ticker, research.dart_earnings(ticker, corp, c.dart_api_key, today, self.http)))
            elif market == "US" and c.finnhub_api_key:
                self._try(f"{ticker} 실적", lambda: db.save_earnings(
                    conn, ticker, research.finnhub_earnings(ticker, c.finnhub_api_key, self.http)))
            # 종목 페이지 재무제표(연간·분기)
            if market == "KR" and (corp := self.dart_codes.get(ticker)):
                self._try(f"{name} 재무제표", lambda: db.save_statements(
                    conn, ticker, statements.dart_statements(corp, c.dart_api_key, today, self.http)))
                # PER·PBR 밴드용 주식 수
                self._try(f"{name} 주식 수", lambda: db.save_shares(
                    conn, ticker, statements.dart_shares(corp, c.dart_api_key, today, self.http)))
            elif market == "US" and (cik := self.sec_ciks.get(ticker.upper())):
                def us_statements(cik=cik, ticker=ticker):
                    lines, shares = statements.sec_statements(cik, self.user_agent, self.http)
                    db.save_statements(conn, ticker, lines)
                    db.save_shares(conn, ticker, shares)
                self._try(f"{ticker} 재무제표", us_statements)
        seen = set()
        peers = only_peers if only_peers is not None else db.peer_stocks(conn) if only is None else db.peers_of(conn, [t for t, _, _ in only])
        for ticker, name, market in watched + peers:
            if ticker in seen:
                continue
            seen.add(ticker)
            if market == "KR" and (corp := self.dart_codes.get(ticker)):
                self._try(f"{name} 재무", lambda: db.save_financials(
                    conn, research.dart_financials(ticker, corp, c.dart_api_key, today, self.http)))
            elif market == "US" and (cik := self.sec_ciks.get(ticker.upper())):
                self._try(f"{ticker} 재무", lambda: db.save_financials(
                    conn, research.sec_financials(ticker, cik, self.user_agent, self.http)))
