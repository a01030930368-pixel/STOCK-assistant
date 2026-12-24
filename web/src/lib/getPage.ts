// 서버에서 기사 페이지 받기. 야후처럼 응답 머리(쿠키)가 큰 사이트는 Node 기본 fetch가 "Headers Overflow"로
// 실패해서, 머리 크기 제한을 넉넉히 둔 http(s) 요청으로 받아요. 다른 주소로 넘기면 5번까지 따라가요.
// 기사 주소가 집 안 주소(공유기·PC·Tailscale 등)로 넘어가면 열지 않아요(앱 서버가 내부망을 대신 열어 주지 않게).
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX_BYTES = 4_000_000;
const TOTAL_MS = 25_000; // 여러 번 넘겨도 다 합쳐 이 시간 안에

export class PageError extends Error {}

/** 공용 인터넷 주소가 아니면 true (사설망·루프백·링크로컬·CGNAT(Tailscale)·IPv6 로컬) */
export function isPrivateIp(ip: string): boolean {
  let a = ip.toLowerCase();
  if (a.startsWith("::ffff:")) a = a.slice(7);
  if (net.isIPv4(a)) {
    const [x, y] = a.split(".").map(Number);
    return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31)
      || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224;
  }
  if (net.isIPv6(a)) return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  return true;
}

const safeLookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err, "", 4);
    const addrs = list as dns.LookupAddress[];
    if (!addrs.length || addrs.some((x) => isPrivateIp(x.address))) return cb(new PageError("집 안(내부) 주소는 열 수 없어요"), "", 4);
    if ((opts as dns.LookupOptions).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
};

function once(url: string, timeoutMs: number): Promise<{ status: number; location?: string; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return reject(new PageError("웹 주소가 아니에요"));
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (host === "localhost" || (net.isIP(host) && isPrivateIp(host))) return reject(new PageError("집 안(내부) 주소는 열 수 없어요"));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.get(u, {
      lookup: safeLookup,
      headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9", "Accept-Encoding": "gzip, deflate, br" },
      maxHeaderSize: 256 * 1024,
      timeout: timeoutMs,
    }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        return resolve({ status, location: new URL(location, u).toString(), type: "", body: "" });
      }
      const enc = String(res.headers["content-encoding"] ?? "");
      const stream = enc.includes("br") ? res.pipe(zlib.createBrotliDecompress())
        : enc.includes("gzip") ? res.pipe(zlib.createGunzip())
        : enc.includes("deflate") ? res.pipe(zlib.createInflate()) : res;
      const parts: Buffer[] = [];
      let size = 0, tooBig = false;
      stream.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) { tooBig = true; req.destroy(); return reject(new PageError("기사 페이지가 너무 커요")); }
        parts.push(c);
      });
      stream.on("end", () => resolve({ status, type: String(res.headers["content-type"] ?? ""), body: Buffer.concat(parts).toString("utf8") }));
      stream.on("error", (e) => { if (!tooBig) reject(new PageError(`압축 풀기 실패: ${e.message}`)); });
    });
    req.on("timeout", () => req.destroy(new PageError("응답이 너무 늦어요")));
    req.on("error", (e) => reject(e instanceof PageError ? e : new PageError(e.message)));
  });
}

export async function getPage(url: string, timeoutMs = 10000): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PageError("응답이 너무 늦어요")), TOTAL_MS); });
  try {
    return await Promise.race([follow(url, timeoutMs), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function follow(url: string, timeoutMs: number): Promise<string> {
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const res = await once(cur, timeoutMs);
    if (res.location) { cur = res.location; continue; }
    if (res.status !== 200) throw new PageError(`사이트 응답 ${res.status}`);
    if (res.type && !res.type.includes("html")) throw new PageError("기사 페이지가 아니에요");
    return res.body;
  }
  throw new PageError("다른 주소로 너무 많이 넘겨요");
}
