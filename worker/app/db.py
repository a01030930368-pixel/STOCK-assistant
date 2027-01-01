from datetime import datetime, timedelta, timezone
from decimal import Decimal

import psycopg
from psycopg.types.json import Jsonb

from .alerts import Alert
from .levels import Level
from .calendar import Event, is_holiday
from .kiwoom import Balance, Cash, UsBalance
from .macro import Indicator
from .research import Earnings, Financials, News


# 이미 만들어진 DB에도 새 테이블이 생기도록 시작할 때 실행합니다. db/schema.sql과 같아야 합니다.
MIGRATIONS = [
    """CREATE TABLE IF NOT EXISTS us_account_summary (
      id             INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      total_buy      NUMERIC(20, 4) NOT NULL,
      total_eval     NUMERIC(20, 4) NOT NULL,
      total_pnl      NUMERIC(20, 4) NOT NULL,
      total_pnl_pct  NUMERIC(8, 2) NOT NULL,
      exch_rate      NUMERIC(12, 4) NOT NULL,
      synced_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS macro_indicators (
      code        TEXT PRIMARY KEY,
      value       NUMERIC(12, 4) NOT NULL,
      as_of       TEXT NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "ALTER TABLE macro_snapshots ADD COLUMN IF NOT EXISTS us_inflation NUMERIC(5, 2)",
    """CREATE TABLE IF NOT EXISTS stock_news (
      ticker        TEXT NOT NULL,
      url           TEXT NOT NULL,
      title         TEXT NOT NULL,
      source        TEXT NOT NULL,
      published_at  TIMESTAMPTZ NOT NULL,
      summary       TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (ticker, url)
    )""",
    "ALTER TABLE stock_news ADD COLUMN IF NOT EXISTS title_ko TEXT",
    "ALTER TABLE stock_news ADD COLUMN IF NOT EXISTS summary_ko TEXT",
    """CREATE TABLE IF NOT EXISTS stock_earnings (
      ticker        TEXT NOT NULL,
      period        TEXT NOT NULL,
      title         TEXT NOT NULL,
      url           TEXT NOT NULL,
      reported_on   DATE,
      eps_actual    NUMERIC(14, 4),
      eps_estimate  NUMERIC(14, 4),
      PRIMARY KEY (ticker, url, title)
    )""",
    """CREATE TABLE IF NOT EXISTS stock_financials (
      ticker               TEXT NOT NULL,
      period               TEXT NOT NULL,
      revenue              NUMERIC(24, 2),
      operating_income     NUMERIC(24, 2),
      liabilities          NUMERIC(24, 2),
      equity               NUMERIC(24, 2),
      operating_cash_flow  NUMERIC(24, 2),
      fetched_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (ticker, period)
    )""",
    """CREATE TABLE IF NOT EXISTS stock_peers (
      ticker       TEXT NOT NULL,
      peer_ticker  TEXT NOT NULL,
      peer_name    TEXT NOT NULL,
      peer_market  TEXT NOT NULL CHECK (peer_market IN ('KR', 'US')),
      PRIMARY KEY (ticker, peer_ticker)
    )""",
    """CREATE TABLE IF NOT EXISTS cash_balances (
      market      TEXT PRIMARY KEY CHECK (market IN ('KR', 'US')),
      currency    TEXT NOT NULL,
      deposit     NUMERIC(20, 4) NOT NULL,
      d2_deposit  NUMERIC(20, 4),
      orderable   NUMERIC(20, 4),
      synced_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS calendar_events (
      day     DATE NOT NULL,
      kind    TEXT NOT NULL CHECK (kind IN ('holiday', 'earnings', 'policy', 'economic', 'dividend')),
      market  TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      ticker  TEXT NOT NULL DEFAULT '',
      title   TEXT NOT NULL,
      detail  TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (day, kind, market, ticker, title)
    )""",
    """CREATE TABLE IF NOT EXISTS price_history (
      ticker  TEXT NOT NULL,
      day     DATE NOT NULL,
      close   NUMERIC(18, 4) NOT NULL,
      PRIMARY KEY (ticker, day)
    )""",
    # 캔들·거래량 차트용. 예전 DB에는 종가만 있었습니다.
    "ALTER TABLE price_history ADD COLUMN IF NOT EXISTS open NUMERIC(18, 4)",
    "ALTER TABLE price_history ADD COLUMN IF NOT EXISTS high NUMERIC(18, 4)",
    "ALTER TABLE price_history ADD COLUMN IF NOT EXISTS low NUMERIC(18, 4)",
    "ALTER TABLE price_history ADD COLUMN IF NOT EXISTS volume NUMERIC(20, 0)",
    """CREATE TABLE IF NOT EXISTS chart_memos (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL,
      day         DATE NOT NULL,
      body        TEXT NOT NULL CHECK (length(trim(body)) > 0),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS screener_stocks (
      ticker         TEXT PRIMARY KEY,
      name           TEXT NOT NULL,
      market         TEXT NOT NULL,
      day            DATE NOT NULL,
      price          NUMERIC(18, 4) NOT NULL,
      change_pct     NUMERIC(10, 2),
      trade_value    NUMERIC(22, 0) NOT NULL,
      volume_ratio   NUMERIC(10, 2),
      rsi14          NUMERIC(6, 2),
      ma5            NUMERIC(18, 4),
      ma20           NUMERIC(18, 4),
      ma20_gap_pct   NUMERIC(10, 2),
      golden_cross   BOOLEAN NOT NULL DEFAULT false,
      high_52w       NUMERIC(18, 4) NOT NULL,
      near_high_pct  NUMERIC(10, 2) NOT NULL,
      spark          NUMERIC[] NOT NULL DEFAULT '{}',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 처음 만들 때만 기본 조건 4개를 넣습니다. 사용자가 지운 뒤 다시 생기지 않게 테이블이 없을 때만 실행합니다.
    """DO $$ BEGIN
      IF to_regclass('public.screener_presets') IS NULL THEN
        CREATE TABLE screener_presets (
          id          SERIAL PRIMARY KEY,
          name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
          rules       JSONB NOT NULL DEFAULT '{}',
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        INSERT INTO screener_presets (name, rules) VALUES
          ('거래대금 터진 종목', '{"minValueEok": 1500, "volRatioMin": 1.5, "chgMin": -5, "chgMax": 10}'),
          ('눌림목', '{"rsiMax": 35, "ma20": "below"}'),
          ('신고가 근접', '{"nearHighPct": 5}'),
          ('골든크로스', '{"goldenCross": true}');
      END IF;
    END $$""",
    """CREATE TABLE IF NOT EXISTS minute_bars (
      ticker  TEXT NOT NULL,
      ts      TIMESTAMPTZ NOT NULL,
      open    NUMERIC(18, 4) NOT NULL,
      high    NUMERIC(18, 4) NOT NULL,
      low     NUMERIC(18, 4) NOT NULL,
      close   NUMERIC(18, 4) NOT NULL,
      volume  NUMERIC(20, 0) NOT NULL DEFAULT 0,
      PRIMARY KEY (ticker, ts)
    )""",
    """CREATE TABLE IF NOT EXISTS ai_comments (
      ticker      TEXT NOT NULL,
      day         DATE NOT NULL,
      tone        TEXT NOT NULL,
      body        TEXT NOT NULL,
      model       TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (ticker, day)
    )""",
    """CREATE TABLE IF NOT EXISTS notices_sent (
      key      TEXT PRIMARY KEY,
      sent_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 금리 결정·만기일(policy)과 미국 경제지표 발표일(economic)을 일정에 넣을 수 있게 합니다.
    "ALTER TABLE calendar_events DROP CONSTRAINT IF EXISTS calendar_events_kind_check",
    """ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_kind_check
       CHECK (kind IN ('holiday', 'earnings', 'policy', 'economic', 'dividend'))""",
    """CREATE TABLE IF NOT EXISTS watchlist (
      ticker      TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      market      TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      memo        TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS watch_quotes (
      ticker      TEXT PRIMARY KEY,
      price       NUMERIC(18, 4) NOT NULL,
      change_pct  NUMERIC(8, 2),
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "ALTER TABLE alerts ADD COLUMN IF NOT EXISTS memo TEXT NOT NULL DEFAULT ''",
    """CREATE TABLE IF NOT EXISTS stock_sectors (
      ticker      TEXT PRIMARY KEY,
      market      TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      sector      TEXT NOT NULL DEFAULT '',
      custom      TEXT,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS stock_dividends (
      ticker   TEXT NOT NULL,
      ex_date  DATE NOT NULL,
      amount   NUMERIC(18, 4) NOT NULL,
      PRIMARY KEY (ticker, ex_date)
    )""",
    """CREATE TABLE IF NOT EXISTS app_settings (
      key    TEXT PRIMARY KEY,
      value  JSONB NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS trade_fills (
      fill_key    TEXT PRIMARY KEY,
      market      TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      trade_date  DATE NOT NULL,
      ticker      TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      side        TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
      quantity    NUMERIC(18, 4) NOT NULL,
      price       NUMERIC(18, 4) NOT NULL,
      fee         NUMERIC(18, 4),
      fill_time   TEXT,
      fill_count  INT NOT NULL DEFAULT 1,
      source      TEXT NOT NULL,
      hidden      BOOLEAN NOT NULL DEFAULT false,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "ALTER TABLE buy_entries ADD COLUMN IF NOT EXISTS fill_key TEXT",
    "ALTER TABLE sell_entries ADD COLUMN IF NOT EXISTS fill_key TEXT",
    """CREATE TABLE IF NOT EXISTS book_reviews (
      book_key        TEXT PRIMARY KEY,
      stars           INT CHECK (stars BETWEEN 1 AND 5),
      followed_rules  BOOLEAN,
      thesis          TEXT NOT NULL DEFAULT '',
      plan            TEXT NOT NULL DEFAULT '',
      exit_timing     TEXT NOT NULL DEFAULT '',
      lesson          TEXT NOT NULL DEFAULT '',
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "ALTER TABLE positions ADD COLUMN IF NOT EXISTS book_key TEXT",
    """CREATE TABLE IF NOT EXISTS asset_history (
      day    DATE PRIMARY KEY,
      total  NUMERIC(20, 2) NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS chart_levels (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      kind        TEXT NOT NULL CHECK (kind IN ('support', 'resistance')),
      low         NUMERIC(18, 4) NOT NULL,
      high        NUMERIC(18, 4),
      memo        TEXT NOT NULL DEFAULT '',
      alert       BOOLEAN NOT NULL DEFAULT false,
      last_price  NUMERIC(18, 4),
      alerted_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS chart_levels_ticker_idx ON chart_levels (ticker)",
    "ALTER TABLE chart_levels ADD COLUMN IF NOT EXISTS color TEXT",
    """CREATE TABLE IF NOT EXISTS chart_doodles (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL,
      view        TEXT NOT NULL,
      color       TEXT NOT NULL DEFAULT '#c9a96b',
      points      JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS chart_doodles_ticker_idx ON chart_doodles (ticker, view)",
    # 날짜 계산(CURRENT_DATE)을 한국 날짜로. 새벽 0~9시에 날짜가 하루 밀리던 문제를 막습니다.
    """DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'Asia/Seoul'); END $$""",
    # 키움 기록보다 먼저 산 주식을 팔면 평단을 몰라요. 0%로 두면 통계에서 손실로 세서 비워 둡니다.
    "ALTER TABLE sell_entries ALTER COLUMN avg_buy_price DROP NOT NULL",
    "ALTER TABLE sell_entries ALTER COLUMN return_pct DROP NOT NULL",
    """UPDATE sell_entries s SET avg_buy_price = NULL, return_pct = NULL FROM positions p
       WHERE p.id = s.position_id AND p.book_key IS NOT NULL AND s.return_pct = 0 AND s.avg_buy_price = s.price""",
    # ISA 계좌(키움에서 계좌마다 키를 따로 받아요). 일반 계좌와 섞이지 않게 따로 둡니다.
    """CREATE TABLE IF NOT EXISTS isa_holdings (
      ticker       TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      quantity     NUMERIC(18, 4) NOT NULL,
      avg_price    NUMERIC(18, 4) NOT NULL,
      cur_price    NUMERIC(18, 4) NOT NULL,
      eval_amount  NUMERIC(20, 2) NOT NULL,
      pnl          NUMERIC(20, 2) NOT NULL,
      pnl_pct      NUMERIC(8, 2) NOT NULL,
      synced_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS isa_summary (
      id             INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      total_buy      NUMERIC(20, 2) NOT NULL,
      total_eval     NUMERIC(20, 2) NOT NULL,
      total_pnl      NUMERIC(20, 2) NOT NULL,
      total_pnl_pct  NUMERIC(8, 2) NOT NULL,
      synced_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS isa_cash (
      id          INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      deposit     NUMERIC(20, 4) NOT NULL,
      d2_deposit  NUMERIC(20, 4),
      orderable   NUMERIC(20, 4),
      synced_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS isa_fills (
      fill_key    TEXT PRIMARY KEY,
      trade_date  DATE NOT NULL,
      ticker      TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      side        TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
      quantity    NUMERIC(18, 4) NOT NULL,
      price       NUMERIC(18, 4) NOT NULL,
      fee         NUMERIC(18, 4),
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 매수 당시 기록: 그날 매크로 값(워커가 채움)과 그날까지의 차트 그림(화면이 처음 열 때 한 번 저장)
    "ALTER TABLE buy_entries ADD COLUMN IF NOT EXISTS context JSONB",
    "ALTER TABLE buy_entries ADD COLUMN IF NOT EXISTS chart_png TEXT",
    "ALTER TABLE sell_entries ADD COLUMN IF NOT EXISTS context JSONB",
    "ALTER TABLE sell_entries ADD COLUMN IF NOT EXISTS chart_png TEXT",
    # 손으로 적은 미국 종목이 국내로 저장돼 일기장이 둘로 갈라지던 것을 바로잡습니다. 숫자 없이 영문만인 티커는 미국이에요(국내 ETN Q530036 같은 건 숫자가 있어요).
    "UPDATE positions SET ticker = upper(ticker) WHERE ticker <> upper(ticker)",
    """UPDATE positions SET market = 'US', book_key = CASE WHEN book_key LIKE 'KR:%' THEN 'US:' || substr(book_key, 4) ELSE book_key END
       WHERE market = 'KR' AND ticker ~ '^[A-Z]+([.-][A-Z]+)?$'""",
    """UPDATE book_reviews SET book_key = 'US:' || substr(book_key, 4)
       WHERE book_key LIKE 'KR:%' AND split_part(book_key, ':', 2) ~ '^[A-Z]+([.-][A-Z]+)?$'
         AND NOT EXISTS (SELECT 1 FROM book_reviews r WHERE r.book_key = 'US:' || substr(book_reviews.book_key, 4))""",
    # 보유 국내 종목의 DART 공시(접수 번호 하나에 한 줄). seen_at은 워커가 처음 본 시각이에요.
    """CREATE TABLE IF NOT EXISTS stock_disclosures (
      rcept_no   TEXT PRIMARY KEY,
      ticker     TEXT NOT NULL,
      name       TEXT NOT NULL DEFAULT '',
      title      TEXT NOT NULL,
      filer      TEXT NOT NULL DEFAULT '',
      kind       TEXT NOT NULL,
      important  BOOLEAN NOT NULL DEFAULT false,
      day        DATE NOT NULL,
      seen_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS stock_disclosures_ticker ON stock_disclosures (ticker, day DESC)",
    # 중요한 공시를 AI가 본문을 읽고 숫자를 넣어 정리한 한 줄
    "ALTER TABLE stock_disclosures ADD COLUMN IF NOT EXISTS summary TEXT",
    # 종목 페이지 재무제표(손익·재무상태·현금흐름). kind: Y 연간, Q 분기(석 달), C 올해 누적
    """CREATE TABLE IF NOT EXISTS stock_statements (
      ticker      TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('Y', 'Q', 'C')),
      period      TEXT NOT NULL,
      item        TEXT NOT NULL,
      value       NUMERIC(24, 2) NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (ticker, kind, period, item)
    )""",
    # 날마다 원/달러 기준 환율(한국은행). 미국 주식을 산 날 환율을 찾는 데 써요.
    """CREATE TABLE IF NOT EXISTS fx_daily (
      day   DATE PRIMARY KEY,
      rate  NUMERIC(12, 4) NOT NULL
    )""",
    # 실적 발표 한눈에: 실적이 나올 때마다 숫자 표·최근 분기·예상 대비·AI 해설. id는 KR:접수번호 또는 US:티커:분기
    """CREATE TABLE IF NOT EXISTS earnings_reports (
      id           TEXT PRIMARY KEY,
      ticker       TEXT NOT NULL,
      name         TEXT NOT NULL,
      market       TEXT NOT NULL,
      period       TEXT NOT NULL,
      reported_on  DATE NOT NULL,
      url          TEXT NOT NULL,
      data         JSONB NOT NULL,
      ai           TEXT NOT NULL DEFAULT '',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS earnings_reports_ticker ON earnings_reports (ticker, reported_on DESC)",
    # PER·PBR 밴드용 보통주 수(국내 유통주식수, 미국 표지 주식 수)
    """CREATE TABLE IF NOT EXISTS stock_shares (
      ticker      TEXT PRIMARY KEY,
      shares      NUMERIC(20, 0) NOT NULL,
      as_of       DATE NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 섹터 동향: 지금 지수·등락률·비중(지도 크기)·오늘 많이 움직인 종목, 그리고 지난 종가
    """CREATE TABLE IF NOT EXISTS sector_index (
      market      TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      code        TEXT NOT NULL,
      name        TEXT NOT NULL,
      price       NUMERIC(18, 4) NOT NULL,
      change_pct  NUMERIC(8, 2) NOT NULL,
      weight      NUMERIC(10, 4),
      leaders     JSONB NOT NULL DEFAULT '[]',
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (market, code)
    )""",
    """CREATE TABLE IF NOT EXISTS sector_daily (
      market  TEXT NOT NULL,
      code    TEXT NOT NULL,
      day     DATE NOT NULL,
      close   NUMERIC(18, 4) NOT NULL,
      PRIMARY KEY (market, code, day)
    )""",
    # 투자자별 수급(국내). 금액은 키움 단위 그대로(백만원)
    """CREATE TABLE IF NOT EXISTS investor_flows (
      ticker           TEXT NOT NULL,
      day              DATE NOT NULL,
      close            NUMERIC(18, 2) NOT NULL,
      foreign_net      NUMERIC(20, 0) NOT NULL,
      institution_net  NUMERIC(20, 0) NOT NULL,
      individual_net   NUMERIC(20, 0) NOT NULL,
      PRIMARY KEY (ticker, day)
    )""",
    # 테마 동향(국내): 전체 테마와 내 종목이 든 테마
    """CREATE TABLE IF NOT EXISTS theme_index (
      code        TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      stocks      INTEGER NOT NULL,
      change_pct  NUMERIC(8, 2) NOT NULL,
      week_pct    NUMERIC(8, 2),
      rising      INTEGER NOT NULL,
      falling     INTEGER NOT NULL,
      leader      TEXT NOT NULL DEFAULT '',
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS stock_themes (
      ticker      TEXT NOT NULL,
      code        TEXT NOT NULL,
      name        TEXT NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (ticker, code)
    )""",
    """CREATE TABLE IF NOT EXISTS stock_briefs (
      ticker      TEXT PRIMARY KEY,
      market      TEXT NOT NULL,
      name        TEXT NOT NULL,
      cells       JSONB NOT NULL,
      one_line    TEXT,
      good        JSONB,
      bad         JSONB,
      pending     BOOLEAN NOT NULL DEFAULT true,
      error       TEXT,
      model       TEXT,
      made_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      done_at     TIMESTAMPTZ
    )""",
    """CREATE TABLE IF NOT EXISTS us_ext_quotes (
      ticker      TEXT PRIMARY KEY,
      session     TEXT NOT NULL CHECK (session IN ('pre', 'post')),
      price       NUMERIC(18, 4) NOT NULL,
      base        NUMERIC(18, 4) NOT NULL,
      quoted_at   TIMESTAMPTZ NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 일반 계좌와 ISA를 합친 보유 종목(종목별 한 줄). 알림·브리핑·실적 전날·배당이 ISA 종목도 보게 합니다.
    """CREATE OR REPLACE VIEW held_all AS
  SELECT ticker, max(name) AS name, max(market) AS market, sum(quantity) AS quantity,
    sum(quantity * avg_price) / NULLIF(sum(quantity), 0) AS avg_price, max(cur_price) AS cur_price,
    sum(eval_amount) AS eval_amount, sum(pnl) AS pnl,
    CASE WHEN count(*) = 1 THEN max(pnl_pct)
         ELSE round(sum(pnl) / NULLIF(sum(quantity * avg_price), 0) * 100, 2) END AS pnl_pct
  FROM (SELECT ticker, name, market, quantity, avg_price, cur_price, eval_amount, pnl, pnl_pct FROM holdings WHERE quantity > 0
        UNION ALL SELECT ticker, name, 'KR', quantity, avg_price, cur_price, eval_amount, pnl, pnl_pct FROM isa_holdings WHERE quantity > 0) t
  GROUP BY ticker""",
    """CREATE TABLE IF NOT EXISTS chart_shapes (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      view        TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('trend', 'channel', 'fib')),
      points      JSONB NOT NULL,
      color       TEXT,
      alert       BOOLEAN NOT NULL DEFAULT false,
      last_price  NUMERIC(18, 4),
      alerted_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS chart_shapes_ticker_idx ON chart_shapes (ticker, view)",
    # 관심종목 › 연습하기: 연습용으로 일봉을 받아 둘 큰 종목들, 연습 기록
    """CREATE TABLE IF NOT EXISTS practice_pool (
      ticker      TEXT PRIMARY KEY,
      name        TEXT NOT NULL DEFAULT '',
      market      TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      fetched_at  TIMESTAMPTZ,
      error       TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS practice_sessions (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      start_day   DATE NOT NULL,
      end_day     DATE NOT NULL,
      blind       BOOLEAN NOT NULL DEFAULT true,
      trades      JSONB NOT NULL DEFAULT '[]',
      return_pct  NUMERIC(10, 2) NOT NULL,
      hold_pct    NUMERIC(10, 2) NOT NULL,
      calls       INTEGER NOT NULL DEFAULT 0,
      hits        INTEGER NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 연습용 일봉 받기가 실패하면 몇 번은 몇 시간 뒤 다시 받아 봐요
    "ALTER TABLE practice_pool ADD COLUMN IF NOT EXISTS errors INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE practice_pool ADD COLUMN IF NOT EXISTS retry_at TIMESTAMPTZ",
    # 기업 공부 노트: 회사마다 한 장. fields에 ①~⑩ 칸, ai에 AI 초안(참고용), 다 적으면 done
    """CREATE TABLE IF NOT EXISTS study_notes (
      ticker       TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      market       TEXT NOT NULL CHECK (market IN ('KR', 'US')),
      status       TEXT NOT NULL DEFAULT '공부 중',
      confidence   INTEGER NOT NULL DEFAULT 0,
      fields       JSONB NOT NULL DEFAULT '{}',
      step         INTEGER NOT NULL DEFAULT 0,
      done         BOOLEAN NOT NULL DEFAULT false,
      studied_on   DATE,
      review_on    DATE,
      reminded_on  DATE,
      source       TEXT NOT NULL DEFAULT 'self',
      pick         JSONB,
      ai           JSONB,
      ai_status    TEXT,
      ai_error     TEXT,
      ai_asked_at  TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS study_versions (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL REFERENCES study_notes(ticker) ON DELETE CASCADE,
      fields      JSONB NOT NULL,
      confidence  INTEGER NOT NULL DEFAULT 0,
      price       NUMERIC(18, 4),
      saved_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS study_versions_ticker ON study_versions (ticker, saved_at)",
    # 🤖 AI가 전부 채우기: 초안이 오면 화면이 빈 칸에 다 넣고 한 장 노트로 마쳐요
    "ALTER TABLE study_notes ADD COLUMN IF NOT EXISTS ai_fill BOOLEAN NOT NULL DEFAULT false",
    # 일기장 '수정순' 정렬: 일지를 고친 때
    "ALTER TABLE buy_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ",
    "ALTER TABLE sell_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ",
    # Gemini가 붐비면 노트 초안을 조금 뒤 다시 써 봐요
    "ALTER TABLE study_notes ADD COLUMN IF NOT EXISTS ai_retry_at TIMESTAMPTZ",
    "ALTER TABLE study_notes ADD COLUMN IF NOT EXISTS ai_tries INTEGER NOT NULL DEFAULT 0",
    # 종목 일기장에 내가 직접 적는 사건 메모(날짜로 그 권 타임라인에 끼워요)
    """CREATE TABLE IF NOT EXISTS book_notes (
      id          SERIAL PRIMARY KEY,
      market      TEXT NOT NULL,
      ticker      TEXT NOT NULL,
      day         DATE NOT NULL,
      body        TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS book_notes_stock ON book_notes (market, ticker, day)",
    # 기업 공부 가설: 확인 기준·날짜가 있는 내 생각. status watch 지켜보는 중 / ok 맞아 가는 중 / bad 흔들림 / right 맞음 / wrong 틀림
    # metric·op·target이 있으면 분기 숫자로 앱이 확인해요. ai는 AI·숫자가 제안한 판정({status, why, at, by})
    """CREATE TABLE IF NOT EXISTS study_theses (
      id          SERIAL PRIMARY KEY,
      ticker      TEXT NOT NULL REFERENCES study_notes(ticker) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      rule        TEXT NOT NULL DEFAULT '',
      due_on      DATE,
      metric      TEXT,
      op          TEXT CHECK (op IN ('>=', '<=')),
      target      NUMERIC(14, 2),
      status      TEXT NOT NULL DEFAULT 'watch' CHECK (status IN ('watch', 'ok', 'bad', 'right', 'wrong')),
      source      TEXT NOT NULL DEFAULT 'self',
      ai          JSONB,
      scanned_at  TIMESTAMPTZ,
      decided_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 가설 근거: 실적·공시·뉴스·분기 숫자·내 메모. ref로 같은 근거가 두 번 붙지 않게 해요
    """CREATE TABLE IF NOT EXISTS study_evidence (
      id          SERIAL PRIMARY KEY,
      thesis_id   INTEGER NOT NULL REFERENCES study_theses(id) ON DELETE CASCADE,
      day         DATE NOT NULL,
      kind        TEXT NOT NULL,
      ref         TEXT NOT NULL,
      text        TEXT NOT NULL,
      url         TEXT NOT NULL DEFAULT '',
      sign        TEXT NOT NULL DEFAULT 'neutral' CHECK (sign IN ('up', 'down', 'neutral')),
      value       NUMERIC(14, 2),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (thesis_id, ref)
    )""",
    "CREATE INDEX IF NOT EXISTS study_evidence_thesis ON study_evidence (thesis_id, day DESC)",
    # 실적 날 점검: 실적이 나오면 한 줄(종목:분기). 점검을 마치면 그때 판정을 items에 남겨요
    """CREATE TABLE IF NOT EXISTS study_reviews (
      id          TEXT PRIMARY KEY,
      ticker      TEXT NOT NULL REFERENCES study_notes(ticker) ON DELETE CASCADE,
      period      TEXT NOT NULL,
      day         DATE NOT NULL,
      items       JSONB NOT NULL DEFAULT '[]',
      memo        TEXT NOT NULL DEFAULT '',
      done_at     TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 지난 실적 발표 목록(국내 잠정실적·정기보고서, 미국 8-K 실적·10-Q·10-K). 숫자는 재무제표에서 붙여요
    """CREATE TABLE IF NOT EXISTS earnings_filings (
      ticker   TEXT NOT NULL,
      day      DATE NOT NULL,
      period   TEXT NOT NULL,
      title    TEXT NOT NULL,
      url      TEXT NOT NULL,
      source   TEXT NOT NULL,
      PRIMARY KEY (ticker, url)
    )""",
    "CREATE INDEX IF NOT EXISTS earnings_filings_ticker ON earnings_filings (ticker, day DESC)",
    # 깊이 보기 탭의 내 생각 한 줄
    "ALTER TABLE study_notes ADD COLUMN IF NOT EXISTS deep_note TEXT NOT NULL DEFAULT ''",
    # 매크로 지수 15분 봉(1일·3일·1주 기간)
    """CREATE TABLE IF NOT EXISTS market_intraday (
      code   TEXT NOT NULL,
      at     TIMESTAMPTZ NOT NULL,
      close  NUMERIC(18, 4) NOT NULL,
      PRIMARY KEY (code, at)
    )""",
    # ISA 체결도 매수일지 체결 목록에 보여요. "일지 안 씀"으로 숨길 수 있게
    "ALTER TABLE isa_fills ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false",
    # 실적 발표의 시장 예상치(미국 Finnhub, 국내는 네이버 예상 칸을 발표 전까지 매일 적어 둔 값)
    """CREATE TABLE IF NOT EXISTS earnings_estimates (
      ticker            TEXT NOT NULL,
      period            TEXT NOT NULL,
      market            TEXT NOT NULL,
      source            TEXT NOT NULL,
      eps_actual        NUMERIC(18, 4),
      eps_estimate      NUMERIC(18, 4),
      revenue_actual    NUMERIC(24, 2),
      revenue_estimate  NUMERIC(24, 2),
      op_estimate       NUMERIC(24, 2),
      net_estimate      NUMERIC(24, 2),
      reported_on       DATE,
      hour              TEXT,
      as_of             DATE NOT NULL,
      PRIMARY KEY (ticker, period)
    )""",
    # 실적 예측 내기: 발표 전에 적은 내 예측(매출·영업이익이 예상보다 높다/비슷/낮다, 다음 날 주가), 발표 뒤 워커가 채점
    """CREATE TABLE IF NOT EXISTS earnings_bets (
      ticker      TEXT NOT NULL,
      period      TEXT NOT NULL,
      market      TEXT NOT NULL,
      rev_dir     TEXT,
      rev_value   NUMERIC(24, 2),
      op_dir      TEXT,
      op_value    NUMERIC(24, 2),
      px_dir      TEXT,
      px_pct      NUMERIC(8, 2),
      confidence  INT NOT NULL DEFAULT 60,
      reason      TEXT NOT NULL DEFAULT '',
      est_rev     NUMERIC(24, 2),
      est_op      NUMERIC(24, 2),
      result      JSONB,
      scored_at   TIMESTAMPTZ,
      notified    BOOLEAN NOT NULL DEFAULT false,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (ticker, period)
    )""",
    # 위기 리허설 '그때 그대로': 과거 위기 구간 일봉(지수·보유 종목)과 받은 기록
    """CREATE TABLE IF NOT EXISTS crisis_prices (
      code   TEXT NOT NULL,
      day    DATE NOT NULL,
      close  NUMERIC(18, 4) NOT NULL,
      PRIMARY KEY (code, day)
    )""",
    """CREATE TABLE IF NOT EXISTS crisis_fetch (
      code        TEXT NOT NULL,
      win         TEXT NOT NULL,
      rows        INT NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (code, win)
    )""",
    # 연습하기 › 실험실: 내 매매 규칙과 그 규칙을 연습용 종목 일봉에 돌린 결과
    """CREATE TABLE IF NOT EXISTS lab_rules (
      id          SERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      rule        JSONB NOT NULL,
      status      TEXT NOT NULL DEFAULT 'queued',
      error       TEXT,
      result      JSONB,
      asked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      done_at     TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # 워커가 꺼져 있던 날은 가격 기록으로 채운 추정값이에요(수익 달력에 '추정'으로 보여요).
    "ALTER TABLE asset_history ADD COLUMN IF NOT EXISTS estimated BOOLEAN NOT NULL DEFAULT false",
    # 실적 뒤 가설 자동 채점 결과 {at, grades: [{thesis, title, prev, verdict, evidence}]}
    "ALTER TABLE study_reviews ADD COLUMN IF NOT EXISTS ai JSONB",
    # 뉴스: Finnhub 중간 주소를 따라간 진짜 기사 주소, AI 3줄 요약·호재/악재·중요 표시
    "ALTER TABLE stock_news ADD COLUMN IF NOT EXISTS real_url TEXT",
    "ALTER TABLE stock_news ADD COLUMN IF NOT EXISTS ai JSONB",
    # 종목 '전문가' 탭: 투자의견 수·목표가·최근 리포트(data)와 AI 찬성 vs 걱정(ai). worker/app/experts.py
    """CREATE TABLE IF NOT EXISTS analyst_views (
         ticker TEXT PRIMARY KEY, market TEXT NOT NULL, data JSONB NOT NULL, ai JSONB, sig TEXT,
         updated_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
    # 직접 적은 입금(+)·출금(−). 수익 달력·주간 성적표 손익에서 빼요(예: 친구 몫 떼어 준 돈).
    """CREATE TABLE IF NOT EXISTS cash_flows (
         id SERIAL PRIMARY KEY, day DATE NOT NULL, amount NUMERIC(20, 2) NOT NULL, memo TEXT NOT NULL DEFAULT '',
         created_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
    # 키움 거래내역에서 자동으로 찾은 입출금(source='kiwoom', ref로 한 번만). 지우면 hidden으로 남겨 다시 안 들어와요.
    "ALTER TABLE cash_flows ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual'",
    "ALTER TABLE cash_flows ADD COLUMN IF NOT EXISTS ref TEXT",
    "ALTER TABLE cash_flows ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false",
    "CREATE UNIQUE INDEX IF NOT EXISTS cash_flows_ref ON cash_flows (ref)",
    # 뉴스를 1년 치 쌓아서 찾기 빠르게(종목별 최신순, 기사 읽기 화면의 주소 확인, 오래된 것 지우기)
    "CREATE INDEX IF NOT EXISTS stock_news_ticker_time ON stock_news (ticker, published_at DESC)",
    "CREATE INDEX IF NOT EXISTS stock_news_time ON stock_news (published_at)",
    "CREATE INDEX IF NOT EXISTS stock_news_url ON stock_news (url)",
    "CREATE INDEX IF NOT EXISTS stock_news_real_url ON stock_news (real_url)",
    # 앱 안 기사 화면에서 AI가 다듬은 한국어 번역(한 번 다듬은 기사는 다시 AI를 부르지 않아요).
    # 주간 앱 점검: 날마다 무슨 일이 몇 번 실패했는지, PC가 꺼져 있던 구간
    """CREATE TABLE IF NOT EXISTS health_counts (
         day DATE NOT NULL,
         label TEXT NOT NULL,
         count INT NOT NULL DEFAULT 0,
         sample TEXT NOT NULL DEFAULT '',
         PRIMARY KEY (day, label))""",
    """CREATE TABLE IF NOT EXISTS downtimes (
         off_at TIMESTAMPTZ PRIMARY KEY,
         on_at TIMESTAMPTZ NOT NULL,
         woke BOOLEAN NOT NULL DEFAULT false)""",
    """CREATE TABLE IF NOT EXISTS news_reads (
         url TEXT PRIMARY KEY,
         body JSONB NOT NULL,
         model TEXT NOT NULL DEFAULT '',
         created_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
    # 차트 AI 해설: 같은 날 같은 종목(또는 같은 바둑판)은 다시 AI를 부르지 않아요.
    """CREATE TABLE IF NOT EXISTS chart_ai (
         key TEXT NOT NULL,
         day DATE NOT NULL,
         body JSONB NOT NULL,
         model TEXT NOT NULL DEFAULT '',
         created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         PRIMARY KEY (key, day))""",
    # 가격 예상 기록: 그날 보여 준 '평소' 4칸 확률을 남겨 두고 20거래일 뒤 실제와 견줘 채점해요.
    """CREATE TABLE IF NOT EXISTS forecast_log (
         ticker TEXT NOT NULL,
         day DATE NOT NULL,
         close NUMERIC(18, 4) NOT NULL,
         k NUMERIC(6, 2) NOT NULL,
         probs JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         PRIMARY KEY (ticker, day))""",
    # 일기장 메모의 '다시 볼 날'(그날 아침 텔레그램·일정에 떠요)과 그때 생각 → 실제 결과 한 줄
    "ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS revisit DATE[] NOT NULL DEFAULT '{}'",
    "ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS outcome TEXT",
    "ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS verdict TEXT",
    "ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS outcome_at TIMESTAMPTZ",
    # 그 종목을 처음 살 때 적는 '어디서 알게 됐나'(출처별 성적표에 써요)
    """CREATE TABLE IF NOT EXISTS idea_sources (
         ticker TEXT PRIMARY KEY,
         source TEXT NOT NULL,
         buy_entry_id BIGINT,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
]


def migrate(conn: psycopg.Connection) -> None:
    for statement in MIGRATIONS:
        conn.execute(statement)
    relabel_us_periods(conn)
    set_calendar_start(conn)


SETUP_FIRST_DAY = "2026-10-20"
SETUP_CALENDAR_START = "2026-10-29"


def set_calendar_start(conn: psycopg.Connection) -> None:
    """수익 달력을 어느 날 기록부터 계산할지 한 번만 정해요.
    처음 설치하던 2026-10-20~28 기록은 계좌에 들어온 현금이 총자산에 하루이틀 늦게 잡혀서
    입금한 날은 손실, 주식을 산 날은 수익처럼 보였어요. 그 기록으로 시작한 설치만 10-29부터 계산해요."""
    if get_setting(conn, "asset_start") is not None:
        return
    first = conn.execute("SELECT min(day)::text FROM asset_history").fetchone()[0]
    if first is None:
        return  # 아직 기록이 없으면 다음에 다시 봐요.
    set_setting(conn, "asset_start", SETUP_CALENDAR_START if first == SETUP_FIRST_DAY else "")


US_TICKER = "ticker ~ '^[A-Z]'"


def _shift(period: str, n: int) -> str:
    i = int(period[:4]) * 4 + int(period[5:]) - 1 + n
    return f"{i // 4}Q{i % 4 + 1}"


def _relabel(conn, table: str, key: str, rows: list[tuple], set_extra: str = "", unique: bool = True, mine: str = "") -> None:
    """rows: [(티커, 키 값, 옛 분기, 새 분기)]. 바꾸는 중 이름이 겹치지 않게 임시 이름을 거쳐요.
    같은 종목에 새 분기가 이미 있으면 옛 줄을 지워요. set_extra: 같이 바꿀 칸(예: "id = %(ticker)s || ':' || %(new)s")."""
    rows = [r for r in rows if r[3] and r[2] != r[3]]
    temps = []
    for n, (t, kv, old, new) in enumerate(rows):
        temp = f"~{n}"
        conn.execute(f"UPDATE {table} SET period = %s WHERE {key} = %s AND period = %s", (temp, kv, old))
        temps.append((t, temp, new))
    for t, temp, new in temps:
        if unique and conn.execute(f"SELECT 1 FROM {table} WHERE ticker = %s AND period = %s", (t, new)).fetchone():
            # 둘 중 내가 적은 게 있는 쪽(mine 조건)을 남겨요
            moved_mine = mine and conn.execute(f"SELECT {mine} FROM {table} WHERE ticker = %s AND period = %s", (t, temp)).fetchone()[0]
            there_mine = mine and conn.execute(f"SELECT {mine} FROM {table} WHERE ticker = %s AND period = %s", (t, new)).fetchone()[0]
            if not (moved_mine and not there_mine):
                conn.execute(f"DELETE FROM {table} WHERE ticker = %s AND period = %s", (t, temp))
                continue
            conn.execute(f"DELETE FROM {table} WHERE ticker = %s AND period = %s", (t, new))
            extra = f", {set_extra}" if set_extra else ""
            conn.execute(f"UPDATE {table} SET period = %(new)s{extra} WHERE ticker = %(ticker)s AND period = %(temp)s",
                         {"new": new, "ticker": t, "temp": temp})
        else:
            extra = f", {set_extra}" if set_extra else ""
            conn.execute(f"UPDATE {table} SET period = %(new)s{extra} WHERE ticker = %(ticker)s AND period = %(temp)s",
                         {"new": new, "ticker": t, "temp": temp})


def relabel_us_periods(conn: psycopg.Connection) -> None:
    """한 번만: 미국 종목 분기 이름을 회계연도(엔비디아 2027Q3)에서 발표일 바로 앞 달력 분기(2026Q3)로 바꿔요.
    예전엔 Finnhub(회계연도)와 SEC(달력)가 섞여, 예측 내기가 지난 실적으로 바로 채점되거나 실적 점검이 두 번 생겼어요."""
    from .earnings import kr_period
    if get_setting(conn, "us_calendar_periods"):
        return
    with conn.transaction():
        # 회계연도 → 달력 분기 짝(발표일을 아는 예상치·실적에서)
        fmap: dict[str, dict[str, str]] = {}
        for t, p, d in conn.execute(
                f"""SELECT ticker, period, reported_on FROM earnings_estimates WHERE {US_TICKER} AND reported_on IS NOT NULL
                    UNION SELECT ticker, period, reported_on FROM earnings_reports WHERE market = 'US'""").fetchall():
            fmap.setdefault(t, {})[p] = kr_period(d)

        def conv(t: str, p: str) -> str:
            m = fmap.get(t) or {}
            if p in m:
                return m[p]
            if not m:
                return p
            last = max(m)
            n = (int(m[last][:4]) * 4 + int(m[last][5:])) - (int(last[:4]) * 4 + int(last[5:]))
            return _shift(p, n)

        est = conn.execute(f"SELECT ticker, period, reported_on FROM earnings_estimates WHERE {US_TICKER}").fetchall()
        _relabel(conn, "earnings_estimates", "ticker", [(t, t, p, kr_period(d) if d else conv(t, p)) for t, p, d in est])
        rep = conn.execute("SELECT id, ticker, period, reported_on FROM earnings_reports WHERE market = 'US'").fetchall()
        _relabel(conn, "earnings_reports", "id", [(t, i, p, kr_period(d)) for i, t, p, d in rep],
                 "id = 'US:' || %(ticker)s || ':' || %(new)s")
        fil = conn.execute(f"""SELECT url, ticker, period, day FROM earnings_filings
                               WHERE {US_TICKER} AND source IN ('sec_10q', 'sec_10k')""").fetchall()
        _relabel(conn, "earnings_filings", "url", [(t, u, p, kr_period(d)) for u, t, p, d in fil], unique=False)
        bets = conn.execute(f"SELECT ticker, period FROM earnings_bets WHERE {US_TICKER}").fetchall()
        _relabel(conn, "earnings_bets", "ticker", [(t, t, p, conv(t, p)) for t, p in bets])
        rev = conn.execute(f"SELECT id, ticker, period, day FROM study_reviews WHERE {US_TICKER} ORDER BY done_at NULLS LAST, id").fetchall()
        _relabel(conn, "study_reviews", "id", [(t, i, p, kr_period(d)) for i, t, p, d in rev],
                 "id = %(ticker)s || ':' || %(new)s", mine="(done_at IS NOT NULL OR memo <> '' OR items <> '[]'::jsonb)")
        set_setting(conn, "us_calendar_periods", True)


def save_balance(conn: psycopg.Connection, balance: Balance) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM holdings WHERE market = 'KR'")
        for h in balance.holdings:
            conn.execute(
                """INSERT INTO holdings (ticker, name, market, quantity, avg_price, cur_price, eval_amount, pnl, pnl_pct)
                   VALUES (%s, %s, 'KR', %s, %s, %s, %s, %s, %s)""",
                (h.ticker, h.name, h.quantity, h.avg_price, h.cur_price, h.eval_amount, h.pnl, h.pnl_pct),
            )
        conn.execute(
            """INSERT INTO account_summary (id, total_buy, total_eval, total_pnl, total_pnl_pct, est_deposit, synced_at)
               VALUES (1, %s, %s, %s, %s, %s, now())
               ON CONFLICT (id) DO UPDATE SET total_buy = EXCLUDED.total_buy, total_eval = EXCLUDED.total_eval,
                 total_pnl = EXCLUDED.total_pnl, total_pnl_pct = EXCLUDED.total_pnl_pct,
                 est_deposit = EXCLUDED.est_deposit, synced_at = now()""",
            (balance.total_buy, balance.total_eval, balance.total_pnl, balance.total_pnl_pct, balance.est_deposit),
        )


def save_us_balance(conn: psycopg.Connection, balance: UsBalance) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM holdings WHERE market = 'US'")
        for h in balance.holdings:
            conn.execute(
                """INSERT INTO holdings (ticker, name, market, quantity, avg_price, cur_price, eval_amount, pnl, pnl_pct)
                   VALUES (%s, %s, 'US', %s, %s, %s, %s, %s, %s)""",
                (h.ticker, h.name, h.quantity, h.avg_price, h.cur_price, h.eval_amount, h.pnl, h.pnl_pct),
            )
        conn.execute(
            """INSERT INTO us_account_summary (id, total_buy, total_eval, total_pnl, total_pnl_pct, exch_rate, synced_at)
               VALUES (1, %s, %s, %s, %s, %s, now())
               ON CONFLICT (id) DO UPDATE SET total_buy = EXCLUDED.total_buy, total_eval = EXCLUDED.total_eval,
                 total_pnl = EXCLUDED.total_pnl, total_pnl_pct = EXCLUDED.total_pnl_pct,
                 exch_rate = COALESCE(NULLIF(EXCLUDED.exch_rate, 0), NULLIF(us_account_summary.exch_rate, 0), 0),
                 synced_at = now()""",
            (balance.total_buy, balance.total_eval, balance.total_pnl, balance.total_pnl_pct, balance.exch_rate),
        )


def save_cash(conn: psycopg.Connection, market: str, cash: Cash) -> None:
    conn.execute(
        """INSERT INTO cash_balances (market, currency, deposit, d2_deposit, orderable, synced_at)
           VALUES (%s, %s, %s, %s, %s, now())
           ON CONFLICT (market) DO UPDATE SET currency = EXCLUDED.currency, deposit = EXCLUDED.deposit,
             d2_deposit = EXCLUDED.d2_deposit, orderable = EXCLUDED.orderable, synced_at = now()""",
        (market, cash.currency, cash.deposit, cash.d2_deposit, cash.orderable),
    )


def save_isa_balance(conn: psycopg.Connection, balance: Balance) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM isa_holdings")
        for h in balance.holdings:
            conn.execute(
                """INSERT INTO isa_holdings (ticker, name, quantity, avg_price, cur_price, eval_amount, pnl, pnl_pct)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                (h.ticker, h.name, h.quantity, h.avg_price, h.cur_price, h.eval_amount, h.pnl, h.pnl_pct),
            )
        conn.execute(
            """INSERT INTO isa_summary (id, total_buy, total_eval, total_pnl, total_pnl_pct, synced_at)
               VALUES (1, %s, %s, %s, %s, now())
               ON CONFLICT (id) DO UPDATE SET total_buy = EXCLUDED.total_buy, total_eval = EXCLUDED.total_eval,
                 total_pnl = EXCLUDED.total_pnl, total_pnl_pct = EXCLUDED.total_pnl_pct, synced_at = now()""",
            (balance.total_buy, balance.total_eval, balance.total_pnl, balance.total_pnl_pct),
        )


def save_isa_cash(conn: psycopg.Connection, cash: Cash) -> None:
    conn.execute(
        """INSERT INTO isa_cash (id, deposit, d2_deposit, orderable, synced_at) VALUES (1, %s, %s, %s, now())
           ON CONFLICT (id) DO UPDATE SET deposit = EXCLUDED.deposit, d2_deposit = EXCLUDED.d2_deposit,
             orderable = EXCLUDED.orderable, synced_at = now()""",
        (cash.deposit, cash.d2_deposit, cash.orderable),
    )


def save_isa_fills(conn: psycopg.Connection, fills) -> None:
    for f in fills:
        conn.execute(
            """INSERT INTO isa_fills (fill_key, trade_date, ticker, name, side, quantity, price, fee)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (fill_key) DO UPDATE SET name = EXCLUDED.name, quantity = EXCLUDED.quantity,
                 price = EXCLUDED.price, fee = EXCLUDED.fee, fetched_at = now()""",
            (f.key, f.day, f.ticker, f.name, f.side, f.quantity, f.price, f.fee),
        )


def entries_without_context(conn: psycopg.Connection, limit: int = 5) -> list[tuple]:
    """그날 매크로를 아직 못 채운 매수·매도 일지: (buy/sell, id, 거래일, 티커, 시장). 매수 먼저예요."""
    return conn.execute(
        """(SELECT 'buy', b.id, b.trade_date, p.ticker, p.market FROM buy_entries b JOIN positions p ON p.id = b.position_id
            WHERE b.context IS NULL ORDER BY b.id DESC LIMIT %s)
           UNION ALL
           (SELECT 'sell', s.id, s.trade_date, p.ticker, p.market FROM sell_entries s JOIN positions p ON p.id = s.position_id
            WHERE s.context IS NULL ORDER BY s.id DESC LIMIT %s)""",
        (limit, limit),
    ).fetchall()


def save_entry_context(conn: psycopg.Connection, side: str, entry_id: int, context: dict) -> None:
    table = "sell_entries" if side == "sell" else "buy_entries"
    conn.execute(f"UPDATE {table} SET context = %s WHERE id = %s", (Jsonb(context), entry_id))


def price_rows_before(conn: psycopg.Connection, ticker: str, day, days: int = 200) -> int:
    return conn.execute(
        "SELECT count(*) FROM price_history WHERE ticker = %s AND day <= %s AND day > %s::date - %s",
        (ticker, day, day, days),
    ).fetchone()[0]


def save_indicators(conn: psycopg.Connection, indicators: list[Indicator]) -> None:
    for i in indicators:
        conn.execute(
            """INSERT INTO macro_indicators (code, value, as_of, fetched_at) VALUES (%s, %s, %s, now())
               ON CONFLICT (code) DO UPDATE SET value = EXCLUDED.value, as_of = EXCLUDED.as_of, fetched_at = now()""",
            (i.code, i.value, i.as_of),
        )


def watched_stocks(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """뉴스·실적·재무·차트를 모을 종목: 보유 종목(ISA 포함), 매매일지에서 보유 중인 종목, 관심종목. (ticker, name, market)"""
    return conn.execute(
        """SELECT ticker, name, market FROM holdings
           UNION SELECT ticker, name, 'KR' FROM isa_holdings
           UNION SELECT ticker, name, market FROM positions WHERE status = 'open'
           UNION SELECT ticker, name, market FROM watchlist
           UNION SELECT ticker, name, market FROM study_notes WHERE status <> '탈락'
           ORDER BY ticker"""
    ).fetchall()


def unpriced_stocks(conn: psycopg.Connection, stale_days: int = 4) -> list[tuple[str, str, str]]:
    """일봉이 없거나 마지막 일봉이 stale_days일보다 오래된 관심종목·ISA·공부 종목. (ticker, name, market)
    연습 문제용으로 예전에 받아 둔 일봉만 있는 종목(예: 인텔)도 바로 최신 일봉을 받게 합니다."""
    return conn.execute(
        """SELECT w.ticker, w.name, w.market FROM (
             SELECT ticker, name, market FROM watchlist UNION SELECT ticker, name, 'KR' FROM isa_holdings
             UNION SELECT ticker, name, market FROM study_notes WHERE status <> '탈락') w
           WHERE COALESCE((SELECT max(day) FROM price_history p WHERE p.ticker = w.ticker), '1900-01-01')
                 < CURRENT_DATE - %s::int
           ORDER BY w.ticker""",
        (stale_days,),
    ).fetchall()


def peer_stocks(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """업종 비교용으로 지정한 비교 기업. 재무만 모읍니다."""
    return conn.execute("SELECT DISTINCT peer_ticker, peer_name, peer_market FROM stock_peers ORDER BY 1").fetchall()


def save_news(conn: psycopg.Connection, items: list[News]) -> None:
    for n in items:
        conn.execute(
            """INSERT INTO stock_news (ticker, url, title, source, published_at, summary) VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (ticker, url) DO UPDATE SET title = EXCLUDED.title, summary = EXCLUDED.summary,
                 title_ko = CASE WHEN stock_news.title = EXCLUDED.title THEN stock_news.title_ko END,
                 summary_ko = CASE WHEN stock_news.summary = EXCLUDED.summary THEN stock_news.summary_ko END""",
            (n.ticker, n.url, n.title, n.source, n.published_at, n.summary),
        )


def prune_news(conn: psycopg.Connection) -> None:
    """'중요' 탭에 지난 소식도 모아 보여 주려고 1년 동안 남겨 둬요. 한 시간에 한 번만 지워요(종목마다 지우면 느려져요)."""
    conn.execute("DELETE FROM stock_news WHERE published_at < now() - interval '365 days'")
    conn.execute("DELETE FROM news_reads WHERE created_at < now() - interval '365 days'")
    conn.execute("DELETE FROM chart_ai WHERE day < current_date - 30")


def untranslated_news(conn: psycopg.Connection, limit: int = 40) -> list[tuple[str, str, str, str | None, str, str | None]]:
    """제목이나 요약에 아직 한국어가 없는 최근 뉴스. (ticker, url, title, title_ko, summary, summary_ko)"""
    return conn.execute(
        """SELECT ticker, url, title, title_ko, summary, summary_ko FROM stock_news
           WHERE title_ko IS NULL OR (summary <> '' AND summary_ko IS NULL)
           ORDER BY published_at DESC LIMIT %s""",
        (limit,),
    ).fetchall()


def save_korean(conn: psycopg.Connection, ticker: str, url: str, title_ko: str, summary_ko: str | None) -> None:
    conn.execute(
        "UPDATE stock_news SET title_ko = %s, summary_ko = %s WHERE ticker = %s AND url = %s",
        (title_ko, summary_ko, ticker, url),
    )


def save_earnings(conn: psycopg.Connection, ticker: str, items: list[Earnings]) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM stock_earnings WHERE ticker = %s", (ticker,))
        for e in items:
            conn.execute(
                """INSERT INTO stock_earnings (ticker, period, title, url, reported_on, eps_actual, eps_estimate)
                   VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                (e.ticker, e.period, e.title, e.url, e.reported_on, e.eps_actual, e.eps_estimate),
            )


def save_financials(conn: psycopg.Connection, items: list[Financials]) -> None:
    for f in items:
        conn.execute(
            """INSERT INTO stock_financials (ticker, period, revenue, operating_income, liabilities, equity, operating_cash_flow, fetched_at)
               VALUES (%s, %s, %s, %s, %s, %s, %s, now())
               ON CONFLICT (ticker, period) DO UPDATE SET revenue = EXCLUDED.revenue, operating_income = EXCLUDED.operating_income,
                 liabilities = EXCLUDED.liabilities, equity = EXCLUDED.equity,
                 operating_cash_flow = EXCLUDED.operating_cash_flow, fetched_at = now()""",
            (f.ticker, f.period, f.revenue, f.operating_income, f.liabilities, f.equity, f.operating_cash_flow),
        )


def save_statements(conn: psycopg.Connection, ticker: str, lines) -> None:
    """받아 온 재무제표로 그 종목 것을 통째로 바꿔요. 아무것도 못 받았으면 예전 것을 그대로 둬요."""
    if not lines:
        return
    conn.execute("DELETE FROM stock_statements WHERE ticker = %s", (ticker,))
    for x in lines:
        conn.execute(
            """INSERT INTO stock_statements (ticker, kind, period, item, value) VALUES (%s, %s, %s, %s, %s)
               ON CONFLICT (ticker, kind, period, item) DO UPDATE SET value = EXCLUDED.value, fetched_at = now()""",
            (ticker, x.kind, x.period, x.item, x.value),
        )


def save_shares(conn: psycopg.Connection, ticker: str, found) -> None:
    """found = (주식 수, 기준일) 또는 None(그대로 둬요)"""
    if not found:
        return
    conn.execute(
        """INSERT INTO stock_shares (ticker, shares, as_of) VALUES (%s, %s, %s)
           ON CONFLICT (ticker) DO UPDATE SET shares = EXCLUDED.shares, as_of = EXCLUDED.as_of, fetched_at = now()""",
        (ticker, found[0], found[1]),
    )


def save_earnings_report(conn: psycopg.Connection, r, ai: str | None = None) -> None:
    """실적 정리를 넣거나 숫자만 새로 바꿔요. ai가 None이면 예전 해설을 그대로 둬요."""
    conn.execute(
        """INSERT INTO earnings_reports (id, ticker, name, market, period, reported_on, url, data, ai)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s, ''))
           ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, reported_on = EXCLUDED.reported_on,
             ai = COALESCE(%s, earnings_reports.ai)""",
        (r.id, r.ticker, r.name, r.market, r.period, r.reported_on, r.url, Jsonb(r.data()), ai, ai),
    )


def earnings_report(conn: psycopg.Connection, rid: str):
    """(Report, ai) 또는 None"""
    from .earnings import Report

    row = conn.execute(
        "SELECT id, ticker, name, market, period, reported_on, url, data, ai FROM earnings_reports WHERE id = %s", (rid,)
    ).fetchone()
    if not row:
        return None
    d = row[7]
    return Report(*row[:7], lines=d.get("lines") or {}, eps=d.get("eps"), revenue_estimate=d.get("revenue_estimate"),
                  history=d.get("history") or [], surprises=d.get("surprises") or []), row[8]


def unreported_preliminary(conn: psycopg.Connection, days: int = 100) -> list[tuple]:
    """정리가 아직 없는 최근 잠정실적 공시(업데이트 전에 이미 본 것). Disclosure 인자 순서로 돌려줘요."""
    return conn.execute(
        """SELECT d.rcept_no, d.ticker, d.name, d.title, d.filer, d.day FROM stock_disclosures d
           WHERE d.kind = 'earnings' AND d.title LIKE '%%영업(잠정)실적%%' AND d.day >= CURRENT_DATE - %s
             AND NOT EXISTS (SELECT 1 FROM earnings_reports r WHERE r.id = 'KR:' || d.rcept_no)
           ORDER BY d.day""",
        (days,),
    ).fetchall()


def has_earnings_report(conn: psycopg.Connection, ticker: str) -> bool:
    return conn.execute("SELECT 1 FROM earnings_reports WHERE ticker = %s LIMIT 1", (ticker,)).fetchone() is not None


def statement_quarters(conn: psycopg.Connection, ticker: str) -> dict[str, dict[str, float]]:
    """재무제표 분기(석 달) 매출·영업이익. {2025Q3: {revenue: …, operating_income: …}}"""
    out: dict[str, dict[str, float]] = {}
    for period, item, value in conn.execute(
        """SELECT period, item, value FROM stock_statements
           WHERE ticker = %s AND kind = 'Q' AND item IN ('revenue', 'operating_income')""", (ticker,)):
        out.setdefault(period, {})[item] = float(value)
    return out


def recent_news(conn: psycopg.Connection, ticker: str, days: int = 3) -> list[tuple[str, str]]:
    """실적 해설에 쓸 최근 뉴스 (제목, 요약). 한국어로 옮긴 게 있으면 그걸 써요."""
    return conn.execute(
        """SELECT COALESCE(title_ko, title), COALESCE(summary_ko, summary) FROM stock_news
           WHERE ticker = %s AND published_at > now() - make_interval(days => %s) ORDER BY published_at DESC LIMIT 8""",
        (ticker, days),
    ).fetchall()


def earnings_soon(conn: psycopg.Connection, ticker: str, start, end) -> bool:
    """그 기간에 실적 발표 일정이 있나(미국 실적은 이때만 자주 확인해요)."""
    return conn.execute(
        "SELECT 1 FROM calendar_events WHERE kind = 'earnings' AND ticker = %s AND day BETWEEN %s AND %s LIMIT 1",
        (ticker, start, end),
    ).fetchone() is not None


def us_stocks(conn: psycopg.Connection) -> list[tuple[str, str, bool, bool]]:
    """실적을 볼 미국 종목: 들고 있는 것, 미국 관심종목, 공부 중인 미국 종목. (ticker, name, 들고 있나, 알릴까)
    공부만 하는 종목은 실적 점검용으로 정리만 하고 텔레그램 실적 알림은 보내지 않아요."""
    return conn.execute(
        """SELECT ticker, max(name), bool_or(held), bool_or(alert) FROM (
             SELECT ticker, name, true AS held, true AS alert FROM holdings WHERE market = 'US' AND quantity > 0
             UNION ALL SELECT ticker, name, false, true FROM watchlist WHERE market = 'US'
             UNION ALL SELECT ticker, name, false, false FROM study_notes WHERE market = 'US' AND status <> '탈락'
           ) h GROUP BY ticker ORDER BY ticker"""
    ).fetchall()


def current_prices(conn: psycopg.Connection) -> dict[str, Decimal]:
    """알림 확인용 현재가. 보유 종목은 잔고 값, 관심종목은 30분 안에 받은 현재가."""
    prices = {row[0]: row[1] for row in conn.execute(
        "SELECT ticker, price FROM watch_quotes WHERE fetched_at > now() - interval '30 minutes' AND price > 0")}
    prices.update({row[0]: row[1] for row in conn.execute("SELECT ticker, cur_price FROM held_all WHERE cur_price > 0")})
    return prices


def watch_targets(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """현재가를 따로 받아야 하는 관심종목: 잔고(ISA 포함)에 없는 것만. (ticker, name, market)"""
    return conn.execute(
        """SELECT w.ticker, w.name, w.market FROM watchlist w
           WHERE NOT EXISTS (SELECT 1 FROM held_all h WHERE h.ticker = w.ticker)
           ORDER BY w.ticker"""
    ).fetchall()


def save_quote(conn: psycopg.Connection, quote) -> None:
    conn.execute(
        """INSERT INTO watch_quotes (ticker, price, change_pct) VALUES (%s, %s, %s)
           ON CONFLICT (ticker) DO UPDATE SET price = EXCLUDED.price, change_pct = EXCLUDED.change_pct, fetched_at = now()""",
        (quote.ticker, quote.price, quote.change_pct),
    )


def sector_due(conn: psycopg.Connection, max_age_days: int = 7) -> list[tuple[str, str, str]]:
    """업종 이름을 새로 받아야 하는 보유·관심·공부 종목. (ticker, name, market)"""
    return conn.execute(
        """SELECT s.ticker, s.name, s.market FROM (
             SELECT ticker, name, market FROM holdings WHERE quantity > 0
             UNION SELECT ticker, name, 'KR' FROM isa_holdings WHERE quantity > 0
             UNION SELECT ticker, name, market FROM watchlist
             UNION SELECT ticker, name, market FROM study_notes WHERE status <> '탈락') s
           LEFT JOIN stock_sectors x ON x.ticker = s.ticker
           WHERE x.ticker IS NULL OR x.sector = '' OR x.fetched_at < now() - make_interval(days => %s)
           ORDER BY s.ticker""",
        (max_age_days,),
    ).fetchall()


def save_sector(conn: psycopg.Connection, ticker: str, market: str, sector: str) -> None:
    # 직접 고친 업종(custom)은 건드리지 않습니다.
    conn.execute(
        """INSERT INTO stock_sectors (ticker, market, sector) VALUES (%s, %s, %s)
           ON CONFLICT (ticker) DO UPDATE SET sector = EXCLUDED.sector, fetched_at = now()""",
        (ticker, market, sector),
    )


def active_alerts(conn: psycopg.Connection) -> list[Alert]:
    rows = conn.execute("SELECT id, ticker, name, kind, direction, price FROM alerts WHERE active").fetchall()
    return [Alert(*row) for row in rows]


def chart_levels(conn: psycopg.Connection) -> list[Level]:
    rows = conn.execute(
        "SELECT id, ticker, name, kind, low, high, memo, alert, last_price, alerted_at FROM chart_levels ORDER BY id").fetchall()
    return [Level(*r) for r in rows]


def chart_shapes(conn: psycopg.Connection) -> list:
    """일봉 차트에 그린 추세선·채널(알림 판단용)."""
    from .shapes import Shape
    rows = conn.execute(
        "SELECT id, ticker, name, kind, points, alert, last_price, alerted_at FROM chart_shapes WHERE view = 'D' AND kind IN ('trend', 'channel') ORDER BY id").fetchall()
    return [Shape(*r) for r in rows]


def trading_days(conn: psycopg.Connection, ticker: str) -> list[str]:
    return [r[0].isoformat() for r in conn.execute("SELECT day FROM price_history WHERE ticker = %s ORDER BY day", (ticker,))]


def save_shape_seen(conn: psycopg.Connection, shape_id: int, price: Decimal, alerted: bool) -> None:
    conn.execute(
        "UPDATE chart_shapes SET last_price = %s, alerted_at = CASE WHEN %s THEN now() ELSE alerted_at END WHERE id = %s",
        (price, alerted, shape_id),
    )


def save_level_seen(conn: psycopg.Connection, level_id: int, price: Decimal, alerted: bool) -> None:
    conn.execute(
        "UPDATE chart_levels SET last_price = %s, alerted_at = CASE WHEN %s THEN now() ELSE alerted_at END WHERE id = %s",
        (price, alerted, level_id),
    )


def close_sold_positions(conn: psycopg.Connection, market: str) -> list[int]:
    """키움에서 다 판 종목의 '보유 중' 일지를 끝난 것으로 바꾸고 손절·익절 알림을 끕니다.

    잔고에 없고, 마지막 매수 일지 날 이후 매도 체결이 있는 것만요(일지를 먼저 쓰고 아직 안 산 경우는 그대로 둡니다)."""
    with conn.transaction():
        ids = [r[0] for r in conn.execute(
            """UPDATE positions p SET status = 'closed', closed_at = now()
               WHERE p.status = 'open' AND p.market = %s
                 AND NOT EXISTS (SELECT 1 FROM held_all h WHERE h.ticker = p.ticker AND h.market = p.market)
                 AND EXISTS (SELECT 1 FROM trade_fills f WHERE f.ticker = p.ticker AND f.market = p.market AND f.side = 'sell'
                   AND f.trade_date >= COALESCE((SELECT max(trade_date) FROM buy_entries b WHERE b.position_id = p.id), p.created_at::date))
               RETURNING p.id""",
            (market,),
        ).fetchall()]
        if ids:
            conn.execute("UPDATE alerts SET active = false WHERE position_id = ANY(%s) AND kind IN ('stop', 'target') AND active", (ids,))
    return ids


def mark_triggered(conn: psycopg.Connection, alert_id: int) -> None:
    conn.execute("UPDATE alerts SET active = false, triggered_at = now() WHERE id = %s", (alert_id,))


def save_calendar(conn: psycopg.Connection, kind: str, events: list[Event], ticker: str | None = None) -> None:
    """앞으로의 일정을 새로 받은 것으로 바꿉니다. 실적은 종목별로, 휴장일은 한 번에 바꿉니다."""
    with conn.transaction():
        if ticker is None:
            conn.execute("DELETE FROM calendar_events WHERE kind = %s AND day >= CURRENT_DATE", (kind,))
        else:
            conn.execute("DELETE FROM calendar_events WHERE kind = %s AND ticker = %s AND day >= CURRENT_DATE", (kind, ticker))
        for e in events:
            conn.execute(
                """INSERT INTO calendar_events (day, kind, market, ticker, title, detail) VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT DO NOTHING""",
                (e.day, e.kind, e.market, e.ticker, e.title, e.detail),
            )
        conn.execute("DELETE FROM calendar_events WHERE day < CURRENT_DATE - 30")


def balance_synced(conn: psycopg.Connection) -> bool:
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM account_summary) OR EXISTS (SELECT 1 FROM us_account_summary)").fetchone()[0]


def prune_calendar(conn: psycopg.Connection) -> None:
    """팔았거나 관심종목에서 뺀 종목의 앞으로 일정은 지웁니다. 실적은 지켜보는 종목, 배당은 들고 있는 종목만 남겨요."""
    conn.execute(
        """DELETE FROM calendar_events c WHERE c.kind = 'earnings' AND c.day >= CURRENT_DATE AND c.ticker IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM held_all h WHERE h.ticker = c.ticker)
             AND NOT EXISTS (SELECT 1 FROM positions p WHERE p.ticker = c.ticker AND p.status = 'open')
             AND NOT EXISTS (SELECT 1 FROM watchlist w WHERE w.ticker = c.ticker)"""
    )
    conn.execute(
        """DELETE FROM calendar_events c WHERE c.kind = 'dividend' AND c.day >= CURRENT_DATE AND c.ticker IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM held_all h WHERE h.ticker = c.ticker)"""
    )


def held_quantities(conn: psycopg.Connection) -> list[tuple[str, str, str, Decimal]]:
    """(ticker, name, market, quantity)"""
    return conn.execute("SELECT ticker, name, market, quantity FROM held_all ORDER BY ticker").fetchall()


def disclosure_stocks(conn: psycopg.Connection) -> list[tuple[str, str, bool, bool]]:
    """공시를 볼 국내 종목: 일반 계좌·ISA에 들고 있는 것, 국내 관심종목, 공부 중인 국내 종목. (ticker, name, 들고 있나, 알릴까)
    공부만 하는 종목은 가설 근거·실적 점검에 쓰려고 모으기만 하고 텔레그램으로 알리지는 않아요."""
    return conn.execute(
        """SELECT ticker, max(name), bool_or(held), bool_or(alert) FROM (
             SELECT ticker, name, true AS held, true AS alert FROM holdings WHERE market = 'KR' AND quantity > 0
             UNION ALL SELECT ticker, name, true, true FROM isa_holdings WHERE quantity > 0
             UNION ALL SELECT ticker, name, false, true FROM watchlist WHERE market = 'KR'
             UNION ALL SELECT ticker, name, false, false FROM study_notes WHERE market = 'KR' AND status <> '탈락'
           ) h GROUP BY ticker ORDER BY ticker"""
    ).fetchall()


def save_disclosures(conn: psycopg.Connection, rows) -> None:
    for d in rows:
        k = d.kind
        conn.execute(
            """INSERT INTO stock_disclosures (rcept_no, ticker, name, title, filer, kind, important, day)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (rcept_no) DO UPDATE SET title = EXCLUDED.title, kind = EXCLUDED.kind, important = EXCLUDED.important""",
            (d.rcept_no, d.ticker, d.name, d.title, d.filer, k.key, k.important, d.day),
        )
    conn.execute("DELETE FROM stock_disclosures WHERE day < now() - interval '400 days'")


def disclosure_summary(conn: psycopg.Connection, rcept_no: str) -> str:
    row = conn.execute("SELECT summary FROM stock_disclosures WHERE rcept_no = %s", (rcept_no,)).fetchone()
    return (row[0] or "") if row else ""


def save_disclosure_summary(conn: psycopg.Connection, rcept_no: str, summary: str) -> None:
    conn.execute("UPDATE stock_disclosures SET summary = %s WHERE rcept_no = %s", (summary, rcept_no))


def fx_range(conn: psycopg.Connection):
    """(가장 이른 날, 가장 늦은 날) 또는 (None, None)"""
    return conn.execute("SELECT min(day), max(day) FROM fx_daily").fetchone()


def first_us_buy(conn: psycopg.Connection):
    return conn.execute("SELECT min(trade_date) FROM trade_fills WHERE market = 'US' AND side = 'buy'").fetchone()[0]


def save_fx(conn: psycopg.Connection, rows) -> None:
    for day, rate in rows:
        conn.execute("INSERT INTO fx_daily (day, rate) VALUES (%s, %s) ON CONFLICT (day) DO UPDATE SET rate = EXCLUDED.rate", (day, rate))


def save_dividends(conn: psycopg.Connection, ticker: str, rows) -> None:
    for d in rows:
        conn.execute(
            """INSERT INTO stock_dividends (ticker, ex_date, amount) VALUES (%s, %s, %s)
               ON CONFLICT (ticker, ex_date) DO UPDATE SET amount = EXCLUDED.amount""",
            (ticker, d.ex_date, d.amount),
        )


def save_prices(conn: psycopg.Connection, ticker: str, rows) -> None:
    for r in rows:
        conn.execute(
            """INSERT INTO price_history (ticker, day, open, high, low, close, volume) VALUES (%s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (ticker, day) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                 close = EXCLUDED.close, volume = EXCLUDED.volume""",
            (ticker, r.day, r.open, r.high, r.low, r.close, r.volume),
        )


def snapshot_prices(conn: psycopg.Connection, markets: list[str]) -> None:
    """보유 종목 현재가를 그 시장의 오늘 날짜 종가로 적어 둡니다. 장 마감 뒤 마지막 값이 그날 종가가 됩니다.

    정규장이 열린 시장(markets)만 적습니다. 주말·장 전에 켜도 가짜 일봉이 생기지 않아요.
    고가·저가는 지금까지 본 값으로 넓히고, 일봉을 받아 오면 정확한 값으로 덮어씁니다."""
    if not markets:
        return
    conn.execute(
        """INSERT INTO price_history (ticker, day, open, high, low, close)
           SELECT ticker, (now() AT TIME ZONE CASE market WHEN 'KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date,
             cur_price, cur_price, cur_price, cur_price
           FROM holdings WHERE cur_price > 0 AND market = ANY(%s)
           ON CONFLICT (ticker, day) DO UPDATE SET close = EXCLUDED.close,
             open = COALESCE(price_history.open, EXCLUDED.close),
             high = GREATEST(COALESCE(price_history.high, EXCLUDED.close), EXCLUDED.close),
             low = LEAST(COALESCE(price_history.low, EXCLUDED.close), EXCLUDED.close)""",
        (markets,),
    )


def save_screener(conn: psycopg.Connection, market: str, rows) -> None:
    """이번에 계산한 종목으로 그 시장 목록을 통째로 바꿉니다. 순위에서 빠진 종목은 사라집니다."""
    from .screener import dec

    with conn.transaction():
        conn.execute("DELETE FROM screener_stocks WHERE market = %s", (market,))
        for m in rows:
            conn.execute(
                """INSERT INTO screener_stocks (ticker, name, market, day, price, change_pct, trade_value, volume_ratio,
                     rsi14, ma5, ma20, ma20_gap_pct, golden_cross, high_52w, near_high_pct, spark)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                   ON CONFLICT (ticker) DO NOTHING""",
                (m.ticker, m.name, market, m.day, dec(m.price, 4), dec(m.change_pct), dec(m.trade_value, 0),
                 dec(m.volume_ratio), dec(m.rsi14), dec(m.ma5, 4), dec(m.ma20, 4), dec(m.ma20_gap_pct), m.golden_cross,
                 dec(m.high_52w, 4), dec(m.near_high_pct), [dec(v, 4) for v in m.spark]),
            )


def save_minutes(conn: psycopg.Connection, ticker: str, bars, keep_days: int = 90) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO minute_bars (ticker, ts, open, high, low, close, volume) VALUES (%s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (ticker, ts) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                 close = EXCLUDED.close, volume = EXCLUDED.volume""",
            [(ticker, b.ts, b.open, b.high, b.low, b.close, b.volume) for b in bars],
        )
    conn.execute("DELETE FROM minute_bars WHERE ticker = %s AND ts < now() - make_interval(days => %s)", (ticker, keep_days))
    # 예전에 초가 붙은 채 저장된 진행 중 봉을 지웁니다. 같은 분의 완성된 봉이 따로 있습니다.
    conn.execute("DELETE FROM minute_bars WHERE ticker = %s AND extract(second FROM ts) <> 0", (ticker,))


def held_stocks(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    return conn.execute("SELECT ticker, name, market FROM held_all ORDER BY ticker").fetchall()


def ai_comment_days(conn: psycopg.Connection) -> dict[str, object]:
    """종목별 마지막 AI 한마디 날짜."""
    return dict(conn.execute("SELECT ticker, max(day) FROM ai_comments GROUP BY ticker").fetchall())


def save_ai_comment(conn: psycopg.Connection, ticker: str, day, tone: str, body: str, model: str) -> None:
    conn.execute(
        """INSERT INTO ai_comments (ticker, day, tone, body, model) VALUES (%s, %s, %s, %s, %s)
           ON CONFLICT (ticker, day) DO UPDATE SET tone = EXCLUDED.tone, body = EXCLUDED.body, model = EXCLUDED.model, created_at = now()""",
        (ticker, day, tone, body, model),
    )
    conn.execute("DELETE FROM ai_comments WHERE ticker = %s AND day < CURRENT_DATE - 60", (ticker,))


def _plain(v) -> str:
    # Decimal('40.0000') -> '40', 지수 표기(4E+1) 없이
    return format(v.normalize(), "f")


def ai_context(conn: psycopg.Connection, ticker: str, name: str, market: str) -> dict:
    """AI 한마디에 넣을 자료. 없는 항목은 빼고 보냅니다."""
    from .screener import rsi

    ctx: dict = {"ticker": ticker, "name": name, "market": market}
    h = conn.execute("SELECT quantity, avg_price, cur_price, pnl_pct FROM held_all WHERE ticker = %s", (ticker,)).fetchone()
    if h:
        ctx["holding"] = {"quantity": _plain(h[0]), "avg_price": _plain(h[1]), "cur_price": _plain(h[2]), "pnl_pct": h[3]}
    j = conn.execute(
        """SELECT b.reason, b.scenario, b.risk_1, b.risk_2, b.risk_3, b.stop_price, b.target_price
           FROM buy_entries b JOIN positions p ON p.id = b.position_id
           WHERE p.ticker = %s AND p.status = 'open' ORDER BY b.trade_date DESC, b.id DESC LIMIT 1""",
        (ticker,),
    ).fetchone()
    if j:
        ctx["journal"] = {"reason": j[0], "scenario": j[1], "risks": [j[2], j[3], j[4]],
                          "stop_price": _plain(j[5]), "target_price": _plain(j[6])}
    closes = [float(r[0]) for r in conn.execute(
        "SELECT close FROM (SELECT day, close FROM price_history WHERE ticker = %s ORDER BY day DESC LIMIT 250) t ORDER BY day", (ticker,)
    ).fetchall()]
    if len(closes) >= 2:
        last = closes[-1]
        ma20 = sum(closes[-20:]) / len(closes[-20:])
        r = rsi(closes)
        ctx["price"] = {
            "종가": round(last, 2),
            "1개월 등락": f"{(last / closes[-22] - 1) * 100:+.1f}%" if len(closes) >= 22 else None,
            "20일선 대비": f"{(last / ma20 - 1) * 100:+.1f}%",
            "52주 최고가 대비": f"{(last / max(closes) - 1) * 100:+.1f}%",
            "RSI(14)": round(r) if r is not None else None,
        }
    ctx["earnings"] = [
        f"{e[0]} EPS {_plain(e[1])}" + (f" (예상 {_plain(e[2])})" if e[2] is not None else "")
        for e in conn.execute(
            """SELECT COALESCE(to_char(reported_on, 'YYYY-MM-DD'), period), eps_actual, eps_estimate FROM stock_earnings
               WHERE ticker = %s AND eps_actual IS NOT NULL ORDER BY reported_on DESC NULLS LAST LIMIT 2""",
            (ticker,),
        ).fetchall()
    ]
    ctx["events"] = [
        f"{d} {t} {detail}".strip()
        for d, t, detail in conn.execute(
            """SELECT to_char(day, 'YYYY-MM-DD'), title, detail FROM calendar_events
               WHERE ticker = %s AND day BETWEEN CURRENT_DATE AND CURRENT_DATE + 30 ORDER BY day LIMIT 3""",
            (ticker,),
        ).fetchall()
    ]
    # 미국 금리·지표는 국내 종목에도 영향을 주므로 미국 일정은 늘 넣고, 국내 일정은 국내 종목에만 넣습니다.
    ctx["macro"] = [
        f"{d} {t} {detail}".strip()
        for d, t, detail in conn.execute(
            """SELECT to_char(day, 'YYYY-MM-DD'), title, detail FROM calendar_events
               WHERE kind IN ('policy', 'economic') AND (market = 'US' OR market = %s)
                 AND day BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 ORDER BY day LIMIT 6""",
            (market,),
        ).fetchall()
    ]
    ctx["news"] = [
        f"{d} {t}" for d, t in conn.execute(
            """SELECT to_char(published_at, 'MM-DD'), COALESCE(title_ko, title) FROM stock_news
               WHERE ticker = %s AND published_at > now() - interval '7 days' ORDER BY published_at DESC LIMIT 6""",
            (ticker,),
        ).fetchall()
    ]
    return ctx


def notice_sent(conn: psycopg.Connection, key: str) -> bool:
    return conn.execute("SELECT 1 FROM notices_sent WHERE key = %s", (key,)).fetchone() is not None


def mark_notice(conn: psycopg.Connection, key: str) -> None:
    conn.execute("INSERT INTO notices_sent (key) VALUES (%s) ON CONFLICT DO NOTHING", (key,))
    conn.execute("DELETE FROM notices_sent WHERE sent_at < now() - interval '60 days'")


def revisits_due(conn: psycopg.Connection, day) -> list[tuple]:
    """다시 볼 날이 오늘(또는 PC가 꺼져 있던 지난 3일)인 일기장 메모.
    (note_id, revisit_day, market, name, note_day, body, then, now). then은 메모 날 종가, now는 지금 값."""
    return conn.execute(
        """SELECT n.id, d::date, n.market,
                  COALESCE((SELECT name FROM holdings h WHERE h.ticker = n.ticker LIMIT 1),
                           (SELECT name FROM watchlist w WHERE w.ticker = n.ticker LIMIT 1), n.ticker),
                  n.day, n.body,
                  (SELECT close FROM price_history p WHERE p.ticker = n.ticker AND p.day <= n.day ORDER BY p.day DESC LIMIT 1),
                  COALESCE((SELECT cur_price FROM holdings h WHERE h.ticker = n.ticker LIMIT 1),
                           (SELECT price FROM watch_quotes w WHERE w.ticker = n.ticker),
                           (SELECT close FROM price_history p WHERE p.ticker = n.ticker ORDER BY p.day DESC LIMIT 1))
           FROM book_notes n, unnest(n.revisit) d
           WHERE d BETWEEN %s::date - 3 AND %s::date
           ORDER BY d, n.id""",
        (day, day),
    ).fetchall()


def events_on(conn: psycopg.Connection, day) -> list[tuple[str, str, str]]:
    """그날 일정 (kind, title, detail). 실적은 지금 들고 있거나 일지에 열려 있는 종목만 남아 있습니다."""
    return conn.execute(
        "SELECT kind, title, detail FROM calendar_events WHERE day = %s ORDER BY kind, title", (day,)
    ).fetchall()


# 원/달러 환율: 키움 잔고의 환율, 없으면(미국 주식이 없을 때 등) 한국은행 환율.
USD_KRW = """COALESCE(NULLIF((SELECT exch_rate FROM us_account_summary WHERE id = 1), 0),
     (SELECT value FROM macro_indicators WHERE code = 'usdkrw'), 0)"""

# 내 돈 전체(원): 국내·미국·ISA 주식 평가 + 예수금. 예수금은 /잔고와 같이 D+2 값(없으면 지금 값), 달러는 원화로 바꿉니다.
TOTAL_KRW = f"""SELECT COALESCE((SELECT total_eval FROM account_summary WHERE id = 1), 0)
     + COALESCE((SELECT total_eval FROM us_account_summary WHERE id = 1), 0) * {USD_KRW}
     + COALESCE((SELECT sum(COALESCE(d2_deposit, deposit)) FROM cash_balances WHERE currency = 'KRW'), 0)
     + COALESCE((SELECT sum(COALESCE(d2_deposit, deposit)) FROM cash_balances WHERE currency = 'USD'), 0) * {USD_KRW}
     + COALESCE((SELECT total_eval FROM isa_summary WHERE id = 1), 0)
     + COALESCE((SELECT COALESCE(d2_deposit, deposit) FROM isa_cash WHERE id = 1), 0)"""


def earnings_eve(conn: psycopg.Connection, day) -> list[tuple[str, tuple]]:
    """그날 실적을 발표하는 보유 종목: (티커, (이름, 시장, 일정 설명, 평단 대비 %, 비중 %, 손절, 익절, 지난 서프라이즈 %))"""
    rows = conn.execute(
        f"""SELECT h.ticker, h.name, h.market, c.detail, h.pnl_pct,
                  h.eval_amount * CASE WHEN h.market = 'US' THEN {USD_KRW} ELSE 1 END,
                  (SELECT max(price) FROM alerts a WHERE a.ticker = h.ticker AND a.active AND a.kind = 'stop'),
                  (SELECT min(price) FROM alerts a WHERE a.ticker = h.ticker AND a.active AND a.kind = 'target'),
                  (SELECT (e.eps_actual - e.eps_estimate) / NULLIF(abs(e.eps_estimate), 0) * 100 FROM stock_earnings e
                    WHERE e.ticker = h.ticker AND e.eps_actual IS NOT NULL AND e.eps_estimate IS NOT NULL ORDER BY e.period DESC LIMIT 1)
           FROM calendar_events c JOIN held_all h ON h.ticker = c.ticker
           WHERE c.kind = 'earnings' AND c.day = %s ORDER BY h.name""",
        (day,),
    ).fetchall()
    total = conn.execute(TOTAL_KRW).fetchone()[0]
    out = []
    for ticker, name, market, detail, pnl, value, stop, target, surprise in rows:
        weight = float(value) / float(total) * 100 if total and value is not None else None
        out.append((ticker, (name, market, detail or "", float(pnl), weight,
                             float(stop) if stop else None, float(target) if target else None,
                             float(surprise) if surprise is not None else None)))
    return out


def us_settle_day(sold):
    """미국 주식을 판 돈이 키움 예수금에 들어오는 한국 날짜: 미국 다음 영업일(T+1)의 다음 날 아침.
    (월요일 밤에 팔면 수요일, 금요일 밤에 팔면 화요일.) 미국 휴장일(크리스마스·새해 등)은 건너뛰어요."""
    nxt = sold + timedelta(days=1)
    while nxt.weekday() >= 5 or is_holiday("US", nxt):
        nxt += timedelta(days=1)
    return nxt + timedelta(days=1)


def unsettled_sells(conn: psycopg.Connection, day) -> list[tuple]:
    """그날(한국 날짜) 아직 예수금에 안 들어온 미국 주식 매도 대금: [(주문일, 달러)]"""
    rows = conn.execute(
        """SELECT trade_date, sum(quantity * price - COALESCE(fee, 0)) FROM trade_fills
           WHERE market = 'US' AND side = 'sell' AND trade_date <= %s AND trade_date >= %s::date - 7
           GROUP BY trade_date""", (day, day)).fetchall()
    return [(d, float(v)) for d, v in rows if v and d <= day < us_settle_day(d)]


def record_assets(conn: psycopg.Connection, day) -> None:
    """오늘(한국 날짜) 내 돈 전체(원화 환산)를 적어 둡니다. 하루에 여러 번 불려도 마지막 값이 남아요.
    미국 주식을 판 날부터 돈이 들어오기 전까지는 판 돈을 더해요. 안 그러면 판 날 손실, 들어온 날 수익처럼 보여요."""
    fix_unsettled_history(conn)
    total = conn.execute(TOTAL_KRW).fetchone()[0]
    pending = sum(v for _, v in unsettled_sells(conn, day))
    if pending:
        total = (total or 0) + Decimal(str(pending)) * Decimal(str(conn.execute(f"SELECT {USD_KRW}").fetchone()[0] or 0))
    if total and total > 0:
        conn.execute("""INSERT INTO asset_history (day, total) VALUES (%s, %s)
                        ON CONFLICT (day) DO UPDATE SET total = EXCLUDED.total, estimated = false""", (day, total))


def fix_unsettled_history(conn: psycopg.Connection) -> None:
    """예전 기록 중 미국 주식 판 돈이 아직 안 들어와 빠져 있던 날을 한 번만 바로잡아요(그날 환율로)."""
    if get_setting(conn, "unsettled_fixed"):
        return
    # 한 번에 끝내요. 중간에 끊기면 일부 날만 더해진 채 다시 처음부터 더해지는 일이 없게.
    with conn.transaction():
        days = [d for (d,) in conn.execute("SELECT day FROM asset_history WHERE NOT estimated ORDER BY day").fetchall()]
        for day in days:
            pending = sum(v for _, v in unsettled_sells(conn, day))
            if not pending:
                continue
            rate = conn.execute(
                f"""SELECT COALESCE((SELECT rate FROM fx_daily WHERE day <= %s ORDER BY day DESC LIMIT 1), ({USD_KRW}))""",
                (day,)).fetchone()[0]
            if rate:
                conn.execute("UPDATE asset_history SET total = total + %s WHERE day = %s",
                             (Decimal(str(pending)) * Decimal(str(rate)), day))
        set_setting(conn, "unsettled_fixed", True)


def asset_gap_inputs(conn: psycopg.Connection, since):
    """빈 날 채우기에 쓸 값: (기록 [(날, 총액, 추정인지)], 보유 [(티커, 시장, 수량)], 체결 [(날, 티커, 매수/매도, 수량, 가격, 시장)],
    종가 {티커: [(날, 종가)]}, 환율 [(날, 환율)], 지금 환율)"""
    history = [(d, float(t), bool(e)) for d, t, e in conn.execute(
        "SELECT day, total, estimated FROM asset_history WHERE day >= %s ORDER BY day", (since,)).fetchall()]
    held = [(t, m, float(q)) for t, m, q in conn.execute(
        """SELECT ticker, market, quantity FROM holdings WHERE quantity > 0
           UNION ALL SELECT ticker, 'KR', quantity FROM isa_holdings WHERE quantity > 0""").fetchall()]
    fills = [(d, t, side, float(q), float(p), m) for d, t, side, q, p, m in conn.execute(
        """SELECT trade_date, ticker, side, quantity, price, market FROM trade_fills WHERE trade_date >= %s
           UNION ALL SELECT trade_date, ticker, side, quantity, price, 'KR' FROM isa_fills WHERE trade_date >= %s""", (since, since)).fetchall()]
    closes: dict[str, list] = {}
    tickers = sorted({t for t, _, _ in held} | {f[1] for f in fills})
    for t, d, c in conn.execute(
            "SELECT ticker, day, close FROM price_history WHERE ticker = ANY(%s) AND day >= %s - 10 ORDER BY ticker, day",
            (tickers, since)).fetchall():
        closes.setdefault(t, []).append((d, float(c)))
    fx = [(d, float(r)) for d, r in conn.execute("SELECT day, rate FROM fx_daily WHERE day >= %s - 10 ORDER BY day", (since,)).fetchall()]
    now_fx = conn.execute(f"SELECT {USD_KRW}").fetchone()[0]
    return history, held, fills, closes, fx, float(now_fx or 0)


def save_estimated_assets(conn: psycopg.Connection, rows) -> None:
    for day, total in rows:
        # 추정한 날은 가격이 더 들어오면 다시 계산해 고쳐요. 실제 기록은 건드리지 않아요.
        conn.execute("""INSERT INTO asset_history (day, total, estimated) VALUES (%s, %s, true)
                        ON CONFLICT (day) DO UPDATE SET total = EXCLUDED.total WHERE asset_history.estimated""",
                     (day, round(total, 2)))


def weekly_inputs(conn: psycopg.Connection, start, end):
    """주간 성적표에 쓸 값: (지금 전체, start 전날까지 마지막 전체, 보유 종목 줄, 다음 주 일정).
    보유 종목 줄은 (이름, 시장, 종목코드, ISA인지, 수량, 이번 주 마지막 종가, 지난주 마지막 종가)예요. 등락은 briefing.week_moves가 셈해요."""
    now = conn.execute("SELECT total FROM asset_history WHERE day <= %s ORDER BY day DESC LIMIT 1", (end,)).fetchone()
    before = conn.execute("SELECT total, day FROM asset_history WHERE day < %s ORDER BY day DESC LIMIT 1", (start,)).fetchone()
    if before:
        # 그 사이 넣고 뺀 돈은 손익이 아니라서 비교 기준에 더해 둬요(뺀 돈이면 기준이 줄어요).
        flow = conn.execute("SELECT COALESCE(sum(amount), 0) FROM cash_flows WHERE NOT hidden AND day > %s AND day <= %s",
                            (before[1], end)).fetchone()[0]
        before = (before[0] + flow,)
    moves = conn.execute(
        """SELECT h.name, h.market, h.ticker, h.isa, h.quantity,
                  (SELECT close FROM price_history p WHERE p.ticker = h.ticker AND p.day <= %s ORDER BY day DESC LIMIT 1),
                  (SELECT close FROM price_history p WHERE p.ticker = h.ticker AND p.day < %s ORDER BY day DESC LIMIT 1)
           FROM (SELECT ticker, name, market, false AS isa, quantity FROM holdings WHERE quantity > 0
                 UNION SELECT ticker, name || ' (ISA)', 'KR', true, quantity FROM isa_holdings WHERE quantity > 0) h""",
        (end, start),
    ).fetchall()
    events = conn.execute(
        "SELECT day, kind, title FROM calendar_events WHERE day > %s AND day <= %s + 7 ORDER BY day, kind, title", (end, end)
    ).fetchall()
    return (float(now[0]) if now else None, float(before[0]) if before else None,
            [tuple(r) for r in moves], [(d, k, t) for d, k, t in events])


def review_inputs(conn: psycopg.Connection):
    """사후강평 알림에 쓸 (키움 체결 전부, 지금 보유 수량, 강평을 쓴 권 키)."""
    from .books import Trade

    trades = [Trade(*r) for r in conn.execute(
        """SELECT market, ticker, COALESCE(NULLIF(name, ''), ticker), trade_date, fill_time, side, quantity, price, fee,
                  hidden AND NOT EXISTS (SELECT 1 FROM buy_entries b WHERE b.fill_key = f.fill_key)
           FROM trade_fills f"""
    ).fetchall()]
    held = {(m, t): q for m, t, q in conn.execute("SELECT market, ticker, quantity FROM holdings").fetchall()}
    reviewed = {r[0] for r in conn.execute("SELECT book_key FROM book_reviews").fetchall()}
    return trades, held, reviewed


def mistake_sells(conn: psycopg.Connection, since) -> list[tuple]:
    """실수 노트에 쓸 매도 일지: (id, 이름, 매도일, 수익률, 보유일, 사유, 사유 설명, 배운 것, 원칙 지킴, 판 가격, 손절가, 익절가, 시장, 종목코드)"""
    return conn.execute(
        """SELECT s.id, p.name, s.trade_date, s.return_pct, s.holding_days, s.reason_type, s.reason_detail, s.lesson,
                  s.followed_rules, s.price,
                  (SELECT b.stop_price FROM buy_entries b WHERE b.position_id = s.position_id AND b.trade_date <= s.trade_date
                    ORDER BY b.trade_date DESC, b.id DESC LIMIT 1),
                  (SELECT b.target_price FROM buy_entries b WHERE b.position_id = s.position_id AND b.trade_date <= s.trade_date
                    ORDER BY b.trade_date DESC, b.id DESC LIMIT 1),
                  p.market, p.ticker
           FROM sell_entries s JOIN positions p ON p.id = s.position_id
           WHERE s.trade_date >= %s ORDER BY s.trade_date, s.id""",
        (since,),
    ).fetchall()


def mistake_reviews(conn: psycopg.Connection) -> list[tuple]:
    """사후강평: (일기장 키, 별점, 원칙 지킴, 산 이유 돌아보기, 계획대로 했나, 판 타이밍, 교훈). 내용이 하나라도 있는 것만."""
    return conn.execute(
        """SELECT book_key, stars, followed_rules, thesis, plan, exit_timing, lesson FROM book_reviews
           WHERE book_key NOT LIKE '%:open' AND (thesis <> '' OR plan <> '' OR exit_timing <> '' OR lesson <> '')
           ORDER BY book_key"""
    ).fetchall()


def briefing_holdings(conn: psycopg.Connection) -> list[tuple[str, str, float, float | None, float]]:
    """아침 브리핑용 보유 종목 (이름, 시장, 현재가, 전일 대비 %, 평단 대비 %). 국내 먼저, 시장 안에서는 평가금액이 큰 순서입니다."""
    rows = conn.execute(
        """SELECT h.name, h.market, h.cur_price, h.pnl_pct,
                  (SELECT array_agg(close ORDER BY day DESC) FROM
                     (SELECT day, close FROM price_history p WHERE p.ticker = h.ticker ORDER BY day DESC LIMIT 2) t)
           FROM held_all h ORDER BY h.market, h.eval_amount DESC"""
    ).fetchall()
    out = []
    for name, market, price, pnl, closes in rows:
        change = None
        if closes and len(closes) == 2 and closes[1]:
            change = (float(closes[0]) / float(closes[1]) - 1) * 100
        out.append((name, market, float(price), change, float(pnl)))
    return out


# ---------------------------------------------------------------- 텔레그램 명령

def cash_flow_days(conn: psycopg.Connection, since) -> list[tuple]:
    """[(날, 원)] 숨기지 않은 입금(+)·출금(−)"""
    return [(d, float(v)) for d, v in conn.execute(
        "SELECT day, sum(amount) FROM cash_flows WHERE NOT hidden AND day >= %s GROUP BY day ORDER BY day", (since,)).fetchall()]


def first_asset_day(conn: psycopg.Connection):
    return conn.execute("SELECT min(day) FROM asset_history").fetchone()[0]


def save_cash_moves(conn: psycopg.Connection, moves) -> int:
    """키움에서 찾은 입출금을 한 번씩만 적어요. 사람이 지운 것(hidden)은 그대로 둬요."""
    added = 0
    for m in moves:
        cur = conn.execute("""INSERT INTO cash_flows (day, amount, memo, source, ref) VALUES (%s, %s, %s, 'kiwoom', %s)
                              ON CONFLICT (ref) DO NOTHING""", (m.day, m.amount, m.label, m.ref))
        added += cur.rowcount
    dedupe_cash_flows(conn)
    return added


def dedupe_cash_flows(conn: psycopg.Connection) -> None:
    """같은 돈이 두 번 빠지지 않게 정리해요.
    - 예전에 손으로 적은 입출금과 같은 날(±1일)·같은 금액의 키움 기록이 있으면 손으로 적은 쪽을 숨겨요.
    - 내 일반 계좌 ↔ ISA 사이에 옮긴 돈(같은 날, 한쪽 출금·다른 쪽 입금, 같은 금액)은 내 돈 전체가 그대로라 둘 다 숨겨요."""
    conn.execute("""UPDATE cash_flows m SET hidden = true
                    WHERE m.source = 'manual' AND NOT m.hidden AND EXISTS (
                      SELECT 1 FROM cash_flows k WHERE k.source = 'kiwoom' AND NOT k.hidden
                        AND k.amount = m.amount AND abs(k.day - m.day) <= 1)""")
    conn.execute("""UPDATE cash_flows a SET hidden = true
                    WHERE a.source = 'kiwoom' AND NOT a.hidden AND EXISTS (
                      SELECT 1 FROM cash_flows b WHERE b.source = 'kiwoom' AND b.id <> a.id AND b.day = a.day
                        AND b.amount = -a.amount AND split_part(b.ref, ':', 2) <> split_part(a.ref, ':', 2))""")


def save_fills(conn: psycopg.Connection, fills) -> None:
    # kt00015(수수료 포함)가 정본입니다. 하루치 조회(kt00009) 값은 kt00015 값을 덮지 않습니다.
    for f in fills:
        conn.execute(
            """INSERT INTO trade_fills (fill_key, market, trade_date, ticker, name, side, quantity, price, fee, fill_time, fill_count, source)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (fill_key) DO UPDATE SET name = EXCLUDED.name, quantity = EXCLUDED.quantity, price = EXCLUDED.price,
                 fee = EXCLUDED.fee, fill_time = COALESCE(EXCLUDED.fill_time, trade_fills.fill_time),
                 fill_count = EXCLUDED.fill_count, source = EXCLUDED.source, fetched_at = now()
               WHERE trade_fills.source <> 'kt00015' OR EXCLUDED.source = 'kt00015'""",
            (f.key, f.market, f.day, f.ticker, f.name, f.side, f.quantity, f.price, f.fee, f.time, f.count, f.source),
        )


def us_tickers(conn: psycopg.Connection) -> list[str]:
    """체결을 종목별로 물어야 할 때 쓸 미국 종목: 보유, 매매일지, 관심종목, 이미 받은 체결"""
    rows = conn.execute(
        """SELECT ticker FROM holdings WHERE market = 'US'
           UNION SELECT ticker FROM positions WHERE market = 'US'
           UNION SELECT ticker FROM watchlist WHERE market = 'US'
           UNION SELECT ticker FROM trade_fills WHERE market = 'US'
           ORDER BY 1""",
    ).fetchall()
    return [r[0] for r in rows]


def get_setting(conn: psycopg.Connection, key: str):
    row = conn.execute("SELECT value FROM app_settings WHERE key = %s", (key,)).fetchone()
    return row[0] if row else None


def set_setting(conn: psycopg.Connection, key: str, value) -> None:
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        (key, Jsonb(value)),
    )


def clear_setting_if(conn: psycopg.Connection, key: str, seen) -> None:
    """읽었던 값 그대로일 때만 비워요. 그 사이 화면이 새 요청을 남겼으면 그대로 둬서 다음 회차에 처리해요."""
    conn.execute("UPDATE app_settings SET value = %s WHERE key = %s AND value = %s", (Jsonb(None), key, Jsonb(seen)))


def command_accounts(conn: psycopg.Connection) -> tuple[list[tuple], float]:
    """(시장, 평가, 손익, 손익률, 예수금) 목록과 원/달러 환율"""
    cash = {m: float(d2 if d2 is not None else dep) for m, dep, d2 in conn.execute("SELECT market, deposit, d2_deposit FROM cash_balances")}
    out = []
    for market, table in (("KR", "account_summary"), ("US", "us_account_summary")):
        row = conn.execute(f"SELECT total_eval, total_pnl, total_pnl_pct FROM {table} WHERE id = 1").fetchone()
        if row:
            out.append((market, float(row[0]), float(row[1]), float(row[2]), cash.get(market)))
        elif market in cash:
            # 주식은 없어도 예수금만 있는 계좌도 총자산에 넣습니다.
            out.append((market, 0.0, 0.0, 0.0, cash[market]))
    isa = conn.execute("SELECT total_eval, total_pnl, total_pnl_pct FROM isa_summary WHERE id = 1").fetchone()
    isa_cash = conn.execute("SELECT COALESCE(d2_deposit, deposit) FROM isa_cash WHERE id = 1").fetchone()
    if isa or isa_cash:
        out.append(("ISA", *(float(v) for v in (isa or (0, 0, 0))), float(isa_cash[0]) if isa_cash else None))
    rate = conn.execute(f"SELECT {USD_KRW}").fetchone()
    return out, float(rate[0]) if rate else 0.0


def command_holdings(conn: psycopg.Connection) -> list[tuple]:
    # 국내, ISA, 미국 순서. ISA 종목은 이름 뒤에 (ISA)를 붙여 일반 계좌와 구분합니다.
    return [(n, m, float(p), float(r)) for n, m, p, r in conn.execute(
        """SELECT name, market, cur_price, pnl_pct FROM (
             SELECT name, market, cur_price, pnl_pct, eval_amount, CASE market WHEN 'KR' THEN 0 ELSE 2 END AS o
               FROM holdings WHERE quantity > 0
             UNION ALL SELECT name || ' (ISA)', 'KR', cur_price, pnl_pct, eval_amount, 1 FROM isa_holdings WHERE quantity > 0) h
           ORDER BY o, eval_amount DESC""")]


def command_alerts(conn: psycopg.Connection) -> list[tuple]:
    rows = conn.execute(
        """SELECT a.name, COALESCE(h.market, w.market, 'KR'), a.kind, a.direction, a.price, COALESCE(h.cur_price, q.price)
           FROM alerts a
           LEFT JOIN holdings h ON h.ticker = a.ticker
           LEFT JOIN watchlist w ON w.ticker = a.ticker
           LEFT JOIN watch_quotes q ON q.ticker = a.ticker
           WHERE a.active ORDER BY a.name, a.price"""
    ).fetchall()
    return [(n, m, k, d, float(p), float(c) if c is not None else None) for n, m, k, d, p, c in rows]


def command_calendar(conn: psycopg.Connection, today) -> list[tuple]:
    return conn.execute(
        "SELECT day, title FROM calendar_events WHERE day >= %s AND day < %s + 7 ORDER BY day, kind DESC, title",
        (today, today),
    ).fetchall()


def command_watch(conn: psycopg.Connection) -> list[tuple]:
    rows = conn.execute(
        """SELECT w.name, w.market, COALESCE(h.cur_price, q.price), q.change_pct,
             (SELECT a.price FROM alerts a WHERE a.ticker = w.ticker AND a.kind = 'custom' AND a.active
              ORDER BY abs(a.price - COALESCE(h.cur_price, q.price, a.price)) LIMIT 1)
           FROM watchlist w
           LEFT JOIN holdings h ON h.ticker = w.ticker AND h.quantity > 0
           LEFT JOIN watch_quotes q ON q.ticker = w.ticker
           ORDER BY w.created_at"""
    ).fetchall()
    f = lambda v: float(v) if v is not None else None
    return [(n, m, f(c), f(ch), f(t)) for n, m, c, ch, t in rows]


def save_sectors(conn: psycopg.Connection, market: str, rows: list, keep_leaders: bool = True) -> None:
    """지금 섹터 값을 넣어요. 이번에 없는 섹터는 지워요. leaders가 비어 있으면 예전 것을 그대로 둬요."""
    for r in rows:
        conn.execute(
            """INSERT INTO sector_index (market, code, name, price, change_pct, weight, leaders, updated_at)
               VALUES (%s, %s, %s, %s, %s, %s, %s, now())
               ON CONFLICT (market, code) DO UPDATE SET name = EXCLUDED.name, price = EXCLUDED.price,
                 change_pct = EXCLUDED.change_pct, weight = COALESCE(EXCLUDED.weight, sector_index.weight),
                 leaders = CASE WHEN %s AND EXCLUDED.leaders = '[]'::jsonb THEN sector_index.leaders ELSE EXCLUDED.leaders END,
                 updated_at = now()""",
            (market, r.code, r.name, r.price, r.change_pct, r.weight, Jsonb(r.leaders), keep_leaders),
        )
    if rows:
        conn.execute("DELETE FROM sector_index WHERE market = %s AND NOT (code = ANY(%s))", (market, [r.code for r in rows]))


def save_sector_daily(conn: psycopg.Connection, market: str, code: str, closes: list) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO sector_daily (market, code, day, close) VALUES (%s, %s, %s, %s)
               ON CONFLICT (market, code, day) DO UPDATE SET close = EXCLUDED.close""",
            [(market, code, d, c) for d, c in closes],
        )


def save_market_intraday(conn: psycopg.Connection, code: str, bars: list, keep_days: int = 10) -> None:
    """매크로 지수의 15분 봉(1일·3일·1주 차트용). 열흘 넘은 건 적지 않고(받은 한 달 치를 다 적었다 지우지 않게), 남은 것도 지워요."""
    since = datetime.now(timezone.utc) - timedelta(days=keep_days)
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO market_intraday (code, at, close) VALUES (%s, %s, %s)
               ON CONFLICT (code, at) DO UPDATE SET close = EXCLUDED.close""",
            [(code, t, c) for t, c in bars if t >= since],
        )
    conn.execute("DELETE FROM market_intraday WHERE code = %s AND at < now() - make_interval(days => %s)", (code, keep_days))


def flow_targets(conn: psycopg.Connection) -> list[tuple[str, str]]:
    """수급·테마를 볼 국내 종목: 보유(ISA 포함)와 관심종목. (ticker, name)"""
    return conn.execute(
        """SELECT ticker, MIN(name) FROM (
             SELECT ticker, name FROM holdings WHERE quantity > 0 AND market = 'KR'
             UNION SELECT ticker, name FROM isa_holdings WHERE quantity > 0
             UNION SELECT ticker, name FROM watchlist WHERE market = 'KR') s
           WHERE ticker ~ '^[0-9A-Z]{6}$' GROUP BY ticker ORDER BY ticker"""
    ).fetchall()


def save_flows(conn: psycopg.Connection, ticker: str, flows: list) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO investor_flows (ticker, day, close, foreign_net, institution_net, individual_net)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (ticker, day) DO UPDATE SET close = EXCLUDED.close, foreign_net = EXCLUDED.foreign_net,
                 institution_net = EXCLUDED.institution_net, individual_net = EXCLUDED.individual_net""",
            [(ticker, f.day, f.close, f.foreign, f.institution, f.individual) for f in flows],
        )


def save_themes(conn: psycopg.Connection, themes: list) -> None:
    """전체 테마를 새로 넣어요. 이번에 없는 테마는 지워요."""
    for t in themes:
        conn.execute(
            """INSERT INTO theme_index (code, name, stocks, change_pct, week_pct, rising, falling, leader, updated_at)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now())
               ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, stocks = EXCLUDED.stocks, change_pct = EXCLUDED.change_pct,
                 week_pct = EXCLUDED.week_pct, rising = EXCLUDED.rising, falling = EXCLUDED.falling, leader = EXCLUDED.leader, updated_at = now()""",
            (t.code, t.name, t.stocks, t.change_pct, t.week_pct, t.rising, t.falling, t.leader),
        )
    if themes:
        conn.execute("DELETE FROM theme_index WHERE NOT (code = ANY(%s))", ([t.code for t in themes],))


def save_stock_themes(conn: psycopg.Connection, ticker: str, themes: list) -> None:
    conn.execute("DELETE FROM stock_themes WHERE ticker = %s", (ticker,))
    for t in themes:
        conn.execute("INSERT INTO stock_themes (ticker, code, name) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING", (ticker, t.code, t.name))


def traded_unwatched(conn: psycopg.Connection) -> list[tuple[str, str]]:
    """최근 1년 넘게 안 지난 체결이 있는데 지금은 일봉을 모으지 않는 종목(매매 복기용). (ticker, market)"""
    return conn.execute(
        """SELECT DISTINCT ticker, market FROM trade_fills WHERE trade_date >= current_date - 400
           EXCEPT SELECT ticker, market FROM holdings
           EXCEPT SELECT ticker, 'KR' FROM isa_holdings
           EXCEPT SELECT ticker, market FROM watchlist
           ORDER BY 1"""
    ).fetchall()


def briefing_us(conn: psycopg.Connection) -> list[tuple[str, str, float, float, float]]:
    """아침 브리핑 미국 종목 카드: (티커, 이름, 수량, 평단, 지금가). 평가금액이 큰 순서"""
    rows = conn.execute(
        "SELECT ticker, name, quantity, avg_price, cur_price FROM holdings WHERE market = 'US' AND quantity > 0 ORDER BY eval_amount DESC"
    ).fetchall()
    return [(t, n, float(q), float(a), float(c)) for t, n, q, a, c in rows]


def news_since(conn: psycopg.Connection, ticker: str, since) -> list[str]:
    """그 종목 뉴스 제목(한국어가 있으면 한국어), 최근 것부터"""
    rows = conn.execute(
        "SELECT COALESCE(NULLIF(title_ko, ''), title) FROM stock_news WHERE ticker = %s AND published_at >= %s ORDER BY published_at DESC LIMIT 5",
        (ticker, since),
    ).fetchall()
    return [r[0] for r in rows]


def held_news_since(conn: psycopg.Connection, since) -> list[tuple[str, str, str, str]]:
    """내 미국 종목 뉴스 (티커, 제목, 요약, 주소), 최근 것부터. 밤사이 핫이슈 후보로 써요."""
    rows = conn.execute(
        """SELECT n.ticker, COALESCE(NULLIF(n.title_ko, ''), n.title), COALESCE(NULLIF(n.summary_ko, ''), n.summary), n.url
           FROM stock_news n JOIN holdings h ON h.ticker = n.ticker AND h.market = 'US' AND h.quantity > 0
           WHERE n.published_at >= %s ORDER BY n.published_at DESC LIMIT 30""",
        (since,),
    ).fetchall()
    return [(t, ti, su or "", u) for t, ti, su, u in rows]


def us_exchange_rate(conn: psycopg.Connection) -> float | None:
    row = conn.execute("SELECT exch_rate FROM us_account_summary WHERE id = 1").fetchone()
    return float(row[0]) if row and row[0] else None


def us_held_tickers(conn: psycopg.Connection) -> list[str]:
    return [r[0] for r in conn.execute("SELECT ticker FROM holdings WHERE market = 'US' AND quantity > 0 ORDER BY ticker").fetchall()]


def save_ext_quote(conn: psycopg.Connection, q) -> None:
    conn.execute(
        """INSERT INTO us_ext_quotes (ticker, session, price, base, quoted_at, fetched_at) VALUES (%s, %s, %s, %s, %s, now())
           ON CONFLICT (ticker) DO UPDATE SET session = EXCLUDED.session, price = EXCLUDED.price, base = EXCLUDED.base,
             quoted_at = EXCLUDED.quoted_at, fetched_at = now()""",
        (q.ticker, q.session, q.price, q.base, q.at),
    )


def delete_ext_quote(conn: psycopg.Connection, ticker: str) -> None:
    conn.execute("DELETE FROM us_ext_quotes WHERE ticker = %s", (ticker,))


def pending_brief(conn: psycopg.Connection):
    """(ticker, name, market, cells, made_at) 가장 먼저 부탁받은 요약 하나."""
    return conn.execute(
        "SELECT ticker, name, market, cells, made_at FROM stock_briefs WHERE pending ORDER BY made_at LIMIT 1"
    ).fetchone()


def finish_brief(conn: psycopg.Connection, ticker: str, one_line: str | None, good: list[str], bad: list[str],
                 model: str | None, error: str | None, made_at=None) -> None:
    # 쓰는 사이에 '다시 만들기'로 새 요청이 들어왔으면(made_at이 바뀜) 덮지 않고 새 요청을 다시 처리해요.
    conn.execute(
        """UPDATE stock_briefs SET one_line = %s, good = %s, bad = %s, model = %s, error = %s, pending = false, done_at = now()
           WHERE ticker = %s AND (%s::timestamptz IS NULL OR made_at = %s)""",
        (one_line, Jsonb(good), Jsonb(bad), model, error, ticker, made_at, made_at),
    )


def known_stocks(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """텔레그램 질문에서 찾을 종목: 보유·ISA·관심·열린 일지 (ticker, name, market)."""
    rows = conn.execute(
        """SELECT DISTINCT ON (ticker) ticker, name, market FROM (
             SELECT ticker, name, market, 0 AS o FROM holdings WHERE quantity > 0
             UNION ALL SELECT ticker, name, 'KR', 1 FROM isa_holdings WHERE quantity > 0
             UNION ALL SELECT ticker, name, market, 2 FROM watchlist
             UNION ALL SELECT ticker, name, market, 3 FROM positions WHERE status = 'open') s
           ORDER BY ticker, o"""
    ).fetchall()
    return [(t, n, m) for t, n, m in rows]


def last_closes(conn: psycopg.Connection, ticker: str, n: int) -> list[float]:
    rows = conn.execute(
        "SELECT close FROM (SELECT day, close FROM price_history WHERE ticker = %s ORDER BY day DESC LIMIT %s) t ORDER BY day", (ticker, n)
    ).fetchall()
    return [float(r[0]) for r in rows]


def recent_flows(conn: psycopg.Connection, ticker: str, n: int) -> list[tuple[str, float, float, float]]:
    rows = conn.execute(
        """SELECT to_char(day, 'MM-DD'), foreign_net, institution_net, individual_net FROM investor_flows
           WHERE ticker = %s ORDER BY day DESC LIMIT %s""", (ticker, n)
    ).fetchall()
    return [(d, float(f), float(i), float(p)) for d, f, i, p in reversed(rows)]


def recent_filings(conn: psycopg.Connection, ticker: str, days: int) -> list[tuple[str, str]]:
    return conn.execute(
        """SELECT to_char(day, 'MM-DD'), title FROM stock_disclosures
           WHERE ticker = %s AND day >= CURRENT_DATE - %s AND kind NOT IN ('stake', 'other') ORDER BY day DESC LIMIT 5""",
        (ticker, days),
    ).fetchall()


def index_moves(conn: psycopg.Connection) -> dict[str, str]:
    """비교·복기용으로 쌓는 지수 종가(sector_daily 'IX')로 마지막 거래일 등락."""
    out = {}
    for code, label in (("KOSPI", "코스피"), ("SPX", "S&P 500(SPY)")):
        rows = conn.execute(
            "SELECT to_char(day, 'MM-DD'), close FROM sector_daily WHERE market = 'IX' AND code = %s ORDER BY day DESC LIMIT 2", (code,)
        ).fetchall()
        if len(rows) == 2 and float(rows[1][1]):
            out[label] = f"{rows[0][0]} {(float(rows[0][1]) / float(rows[1][1]) - 1) * 100:+.1f}%"
    return out


def seed_practice_pool(conn: psycopg.Connection, rows) -> None:
    for ticker, name, market in rows:
        conn.execute(
            "INSERT INTO practice_pool (ticker, name, market) VALUES (%s, %s, %s) ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name",
            (ticker, name, market),
        )


def practice_due(conn: psycopg.Connection, before, limit: int, kiwoom: bool = True, now=None) -> list:
    """아직 안 받았거나 오래됐거나 다시 받아 볼 때가 된 연습용 종목. 키움 키가 없으면 미국만."""
    return conn.execute(
        """SELECT ticker, market FROM practice_pool
           WHERE (fetched_at IS NULL OR fetched_at < %s OR retry_at <= %s) AND (%s OR market = 'US')
           ORDER BY fetched_at NULLS FIRST, ticker LIMIT %s""",
        (before, now or before, kiwoom, limit),
    ).fetchall()


def practice_fetched(conn: psycopg.Connection, ticker: str, now, error, retry_at=None, tries: int = 1) -> None:
    """받은 결과를 적어요. 실패해서 retry_at을 주면, 연달아 tries번 실패하기 전까지는 그때 다시 받아요(그 뒤로는 오래 쉬어요)."""
    conn.execute(
        """UPDATE practice_pool SET fetched_at = %(now)s, error = %(error)s,
             errors = CASE WHEN %(error)s::text IS NULL THEN 0 ELSE errors + 1 END,
             retry_at = CASE WHEN %(retry)s::timestamptz IS NOT NULL AND errors + 1 < %(tries)s THEN %(retry)s::timestamptz END
           WHERE ticker = %(ticker)s""",
        {"now": now, "error": error, "retry": retry_at, "tries": tries, "ticker": ticker},
    )


# ---------------------------------------------------------------- 기업 공부
def study_universe(conn: psycopg.Connection, market: str | None) -> list[tuple[str, str, str, list[float]]]:
    """🎲 추천 후보: 연습용 큰 종목 중 아직 노트가 없고 가지고 있지 않은 것. (ticker, name, market, 최근 1년 종가)"""
    rows = conn.execute(
        """SELECT p.ticker, p.name, p.market, array_agg(h.close ORDER BY h.day)
           FROM practice_pool p
           JOIN LATERAL (SELECT day, close FROM price_history WHERE ticker = p.ticker ORDER BY day DESC LIMIT 260) h ON true
           WHERE (%s::text IS NULL OR p.market = %s)
             AND NOT EXISTS (SELECT 1 FROM study_notes s WHERE s.ticker = p.ticker)
             AND NOT EXISTS (SELECT 1 FROM held_all a WHERE a.ticker = p.ticker)
           GROUP BY p.ticker, p.name, p.market""",
        (market, market),
    ).fetchall()
    return [(t, n, m, [float(c) for c in closes]) for t, n, m, closes in rows]


def study_coverage(conn: psycopg.Connection) -> dict:
    """지금까지 공부한 업종·주식 유형별 노트 수(탈락 빼고). 업종을 안 적었으면 증권사 업종 분류로 세요."""
    sectors: dict[str, int] = {}
    styles: dict[str, int] = {}
    names: set[str] = set()  # 노트에 적은 업종과 증권사 업종 이름 둘 다(후보 업종과 맞춰 볼 때 써요)
    for fields, known in conn.execute(
        """SELECT s.fields, x.sector FROM study_notes s LEFT JOIN stock_sectors x ON x.ticker = s.ticker WHERE s.status <> '탈락'""",
    ):
        f = fields or {}
        sector = str(f.get("sector") or known or "").strip()
        if sector:
            sectors[sector] = sectors.get(sector, 0) + 1
        names |= {x for x in (sector, str(known or "").strip()) if x}
        for st in f.get("styles") or []:
            styles[str(st)] = styles.get(str(st), 0) + 1
    return {"sectors": sectors, "styles": styles, "names": sorted(names)}


def sectors_of(conn: psycopg.Connection, tickers: list[str]) -> dict[str, str]:
    return dict(conn.execute("SELECT ticker, sector FROM stock_sectors WHERE ticker = ANY(%s) AND sector <> ''", (tickers,)).fetchall())


def study_themes(conn: psycopg.Connection, tickers: list[str]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for t, name in conn.execute("SELECT ticker, name FROM stock_themes WHERE ticker = ANY(%s) ORDER BY name", (tickers,)):
        out.setdefault(t, []).append(name)
    return out


def hot_themes(conn: psycopg.Connection, limit: int = 5) -> list[str]:
    rows = conn.execute(
        """SELECT name FROM theme_index WHERE updated_at > now() - interval '7 days' AND week_pct IS NOT NULL
           ORDER BY week_pct DESC LIMIT %s""", (limit,),
    ).fetchall()
    return [r[0] for r in rows]


def create_ai_study(conn: psycopg.Connection, ticker: str, name: str, market: str, pick: dict, peers: list[dict], draft: bool) -> None:
    conn.execute(
        """INSERT INTO study_notes (ticker, name, market, source, pick, ai_status, ai_asked_at)
           VALUES (%s, %s, %s, 'ai', %s, %s, CASE WHEN %s THEN now() END)
           ON CONFLICT (ticker) DO UPDATE SET pick = EXCLUDED.pick, updated_at = now()""",
        (ticker, name, market, Jsonb(pick), "pending" if draft else None, draft),
    )
    for p in peers:
        conn.execute(
            """INSERT INTO stock_peers (ticker, peer_ticker, peer_name, peer_market) VALUES (%s, %s, %s, %s)
               ON CONFLICT DO NOTHING""", (ticker, p["ticker"], p["name"], p["market"]),
        )


def pending_study_draft(conn: psycopg.Connection):
    """(ticker, name, market, ai_asked_at) 가장 먼저 부탁받은 AI 초안 하나."""
    return conn.execute(
        """SELECT ticker, name, market, ai_asked_at FROM study_notes
           WHERE ai_status = 'pending' AND (ai_retry_at IS NULL OR ai_retry_at <= now()) ORDER BY ai_asked_at NULLS FIRST LIMIT 1"""
    ).fetchone()


def finish_study_draft(conn: psycopg.Connection, ticker: str, draft: dict | None, status: str, error: str | None, asked_at) -> None:
    # 쓰는 사이에 다시 부탁했으면(asked_at이 바뀜) 덮지 않고 새 부탁을 다시 처리해요.
    conn.execute(
        """UPDATE study_notes SET ai = COALESCE(%s::jsonb, ai), ai_status = %s, ai_error = %s
           WHERE ticker = %s AND ai_asked_at IS NOT DISTINCT FROM %s""",
        (Jsonb(draft) if draft is not None else None, status, error, ticker, asked_at),
    )


def retry_study_draft(conn: psycopg.Connection, ticker: str, asked_at, minutes: int, max_tries: int) -> str | None:
    """붐벼서 못 썼을 때 minutes분 뒤 다시 하게 미뤄요. 다시 할 시각(HH:MM)을, 이미 max_tries번 미뤘으면 None을 돌려줘요."""
    row = conn.execute(
        """UPDATE study_notes SET ai_retry_at = now() + make_interval(mins => %s), ai_tries = ai_tries + 1
           WHERE ticker = %s AND ai_asked_at IS NOT DISTINCT FROM %s AND ai_tries < %s
           RETURNING to_char(ai_retry_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI'), ai_tries""",
        (minutes, ticker, asked_at, max_tries),
    ).fetchone()
    if not row:
        return None
    conn.execute("UPDATE study_notes SET ai_error = %s WHERE ticker = %s",
                 (f"Gemini가 붐벼서 {row[0]}에 다시 써 볼게요 ({row[1]}/{max_tries}번째). 그대로 두셔도 돼요.", ticker))
    return row[0]


def defer_study_draft(conn: psycopg.Connection, ticker: str, asked_at, minutes: int) -> bool:
    """재무를 아직 모으는 중이면 minutes분 뒤로 미뤄요. 붐빔 재시도(ai_tries)로는 세지 않아요."""
    return conn.execute(
        """UPDATE study_notes SET ai_retry_at = now() + make_interval(mins => %s)
           WHERE ticker = %s AND ai_status = 'pending' AND ai_asked_at IS NOT DISTINCT FROM %s""",
        (minutes, ticker, asked_at),
    ).rowcount > 0


def finish_study_request(conn: psycopg.Connection, key: str, req_id, value: dict) -> bool:
    """🎲 추천·업종 비교 답을 같은 부탁(id)일 때만 써요. 그 사이 화면이 새 부탁을 남겼으면 덮지 않고 다음 회차에 처리해요."""
    return conn.execute(
        "UPDATE app_settings SET value = %s WHERE key = %s AND value->>'id' IS NOT DISTINCT FROM %s::text",
        (Jsonb(value), key, req_id),
    ).rowcount > 0


def study_context(conn: psycopg.Connection, ticker: str, market: str) -> dict:
    """AI 초안에 넣을 자료: 추천 이유, 최근 연간 매출·영업이익, 테마, 뉴스·공시 제목, 일정."""
    ctx: dict = {}
    row = conn.execute("SELECT pick FROM study_notes WHERE ticker = %s", (ticker,)).fetchone()
    if row and row[0]:
        ctx["pick"] = [row[0].get("flow", "")] + list(row[0].get("why") or [])
    unit = 1e8 if market == "KR" else 1e6
    label = "억원" if market == "KR" else "M달러"
    money = []
    for period, rev, op in conn.execute(
        """SELECT period, MAX(value) FILTER (WHERE item = 'revenue'), MAX(value) FILTER (WHERE item = 'operating_income')
           FROM stock_statements WHERE ticker = %s AND kind = 'Y' GROUP BY period ORDER BY period DESC LIMIT 3""", (ticker,),
    ):
        if rev is not None:
            money.append(f"{period}년 매출 {float(rev) / unit:,.0f}{label}" + (f", 영업이익 {float(op) / unit:,.0f}{label}" if op is not None else ""))
    ctx["money"] = money
    cfo = conn.execute(
        """SELECT period, value FROM stock_statements WHERE ticker = %s AND kind = 'Y' AND item = 'cfo' ORDER BY period DESC LIMIT 3""", (ticker,),
    ).fetchall()
    ctx["cfo"] = [f"{p}년 영업현금흐름 {float(v) / unit:,.0f}{label}" for p, v in cfo if v is not None]
    price = conn.execute("SELECT close FROM price_history WHERE ticker = %s ORDER BY day DESC LIMIT 1", (ticker,)).fetchone()
    ctx["price"] = f"{float(price[0]):,.0f}원" if price and market == "KR" else f"${float(price[0]):,.2f}" if price else ""
    sector = conn.execute("SELECT sector FROM stock_sectors WHERE ticker = %s", (ticker,)).fetchone()
    ctx["sector"] = sector[0] if sector else ""
    ctx["peers"] = [r[0] for r in conn.execute("SELECT peer_name FROM stock_peers WHERE ticker = %s ORDER BY peer_name", (ticker,))]
    ctx["themes"] = study_themes(conn, [ticker]).get(ticker, [])[:5]
    ctx["news"] = [r[0] for r in conn.execute(
        "SELECT COALESCE(title_ko, title) FROM stock_news WHERE ticker = %s ORDER BY published_at DESC LIMIT 8", (ticker,))]
    ctx["filings"] = [f"{d:%m.%d} {t}" for t, d in conn.execute(
        "SELECT title, day FROM stock_disclosures WHERE ticker = %s ORDER BY day DESC LIMIT 6", (ticker,))]
    ctx["events"] = [f"{d:%Y.%m.%d} {t}" for d, t in conn.execute(
        "SELECT day, title FROM calendar_events WHERE ticker = %s AND day >= CURRENT_DATE ORDER BY day LIMIT 4", (ticker,))]
    return ctx


def study_compare_context(conn: psycopg.Connection, tickers: list[str]) -> list[dict]:
    """업종 비교에 넣을 노트 요약: 이름, 한 줄, 강점, 첫 번째 걱정, 최근 영업이익률·매출 성장(%)."""
    out = []
    for ticker, name, fields in conn.execute("SELECT ticker, name, fields FROM study_notes WHERE ticker = ANY(%s) ORDER BY name", (tickers,)):
        f = fields or {}
        risks = [r.get("text") for r in f.get("risks") or [] if isinstance(r, dict) and r.get("text")]
        fin = conn.execute(
            """SELECT revenue, operating_income FROM stock_financials WHERE ticker = %s AND period ~ '^(FY)?[0-9]{4}$'
               ORDER BY regexp_replace(period, '^FY', '') DESC LIMIT 2""", (ticker,),
        ).fetchall()
        margin = growth = None
        if fin and fin[0][0]:
            margin = f"{float(fin[0][1] or 0) / float(fin[0][0]) * 100:.0f}%" if fin[0][1] is not None else None
            if len(fin) > 1 and fin[1][0]:
                growth = f"{(float(fin[0][0]) / float(fin[1][0]) - 1) * 100:+.0f}%"
        out.append({"ticker": ticker, "name": name, "one": str(f.get("one") or "")[:120], "moat": str(f.get("moat") or "")[:120],
                    "risk": (risks[0] if risks else "")[:80], "margin": margin, "growth": growth})
    return out


def study_reminders(conn: psycopg.Connection, today) -> list[tuple]:
    """다시 볼 날이 된 노트. (ticker, name, 판단, 공부한 날, 그때 주가, 지금 주가, market)"""
    return conn.execute(
        """SELECT s.ticker, s.name, s.fields->>'verdict', s.studied_on,
             (SELECT price FROM study_versions v WHERE v.ticker = s.ticker ORDER BY saved_at DESC LIMIT 1),
             (SELECT close FROM price_history p WHERE p.ticker = s.ticker ORDER BY day DESC LIMIT 1), s.market
           FROM study_notes s
           WHERE s.review_on <= %s AND (s.reminded_on IS NULL OR s.reminded_on < s.review_on) AND s.status <> '탈락'
           ORDER BY s.review_on, s.name""", (today,),
    ).fetchall()


def study_reminded(conn: psycopg.Connection, tickers: list[str], today) -> None:
    conn.execute("UPDATE study_notes SET reminded_on = %s WHERE ticker = ANY(%s)", (today, tickers))


def study_unresearched(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """새로 만든 공부 노트 중 재무제표가 아직 없는 종목. 12시간을 기다리지 않고 바로 모아요. (ticker, name, market)"""
    return conn.execute(
        """SELECT s.ticker, s.name, s.market FROM study_notes s
           WHERE s.status <> '탈락' AND NOT EXISTS (SELECT 1 FROM stock_statements t WHERE t.ticker = s.ticker)
           ORDER BY s.created_at"""
    ).fetchall()


def peers_of(conn: psycopg.Connection, tickers: list[str]) -> list[tuple[str, str, str]]:
    return conn.execute(
        "SELECT DISTINCT peer_ticker, peer_name, peer_market FROM stock_peers WHERE ticker = ANY(%s) ORDER BY 1", (tickers,)
    ).fetchall()


def add_study_peers(conn: psycopg.Connection, ticker: str, peers: list[dict]) -> None:
    """AI가 고른 경쟁사를 넣어요. 사용자가 이미 넣은 경쟁사가 있으면 건드리지 않아요."""
    if not peers or conn.execute("SELECT 1 FROM stock_peers WHERE ticker = %s LIMIT 1", (ticker,)).fetchone():
        return
    for p in peers:
        conn.execute(
            """INSERT INTO stock_peers (ticker, peer_ticker, peer_name, peer_market) VALUES (%s, %s, %s, %s)
               ON CONFLICT DO NOTHING""", (ticker, p["ticker"], p["name"], p["market"]),
        )


def study_peers_unresearched(conn: psycopg.Connection) -> list[tuple[str, str, str]]:
    """공부 노트의 비교 기업 중 재무가 아직 없는 것. (ticker, name, market)"""
    return conn.execute(
        """SELECT DISTINCT p.peer_ticker, p.peer_name, p.peer_market FROM stock_peers p
           JOIN study_notes s ON s.ticker = p.ticker
           WHERE NOT EXISTS (SELECT 1 FROM stock_financials f WHERE f.ticker = p.peer_ticker) ORDER BY 1"""
    ).fetchall()


def memo_stocks(conn: psycopg.Connection) -> tuple[list[tuple[str, str, str]], list[tuple[str, str, str]]]:
    """텔레그램 /메모로 고를 수 있는 종목. (보유 종목, 일기장에 있는 전체 종목) 각각 (market, ticker, name).
    보유는 평가금액 큰 순서. 전체는 보유 + 체결·일지에 나온 종목(ISA 체결 제외)."""
    held = conn.execute(
        "SELECT market, ticker, name FROM holdings WHERE quantity > 0 ORDER BY eval_amount DESC NULLS LAST").fetchall()
    rest = conn.execute(
        """SELECT DISTINCT ON (ticker) market, ticker, name FROM (
             SELECT market, ticker, COALESCE(NULLIF(name, ''), ticker) AS name, 0 AS o FROM trade_fills WHERE NOT hidden
             UNION ALL SELECT p.market, p.ticker, p.name, 1 FROM positions p) x
           ORDER BY ticker, o""").fetchall()
    seen = {t for _, t, _ in held}
    return list(held), list(held) + [r for r in rest if r[1] not in seen]


def memo_price(conn: psycopg.Connection, ticker: str) -> tuple[float | None, float | None]:
    """(지금 값, 보유 중이면 수익률%)."""
    row = conn.execute(
        """SELECT COALESCE((SELECT cur_price FROM holdings WHERE ticker = %(t)s AND quantity > 0),
                          (SELECT price FROM watch_quotes WHERE ticker = %(t)s),
                          (SELECT close FROM price_history WHERE ticker = %(t)s ORDER BY day DESC LIMIT 1)),
                  (SELECT pnl_pct FROM holdings WHERE ticker = %(t)s AND quantity > 0)""",
        {"t": ticker},
    ).fetchone()
    return (float(row[0]) if row and row[0] is not None else None, float(row[1]) if row and row[1] is not None else None)


def add_book_note(conn: psycopg.Connection, market: str, ticker: str, day, body: str, revisit: list) -> int:
    row = conn.execute(
        "INSERT INTO book_notes (market, ticker, day, body, revisit) VALUES (%s, %s, %s, %s, %s::date[]) RETURNING id",
        (market, ticker, day, body[:2000], revisit),
    ).fetchone()
    return row[0]
