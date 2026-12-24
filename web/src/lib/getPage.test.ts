import { describe, expect, it } from "vitest";
import { getPage, isPrivateIp } from "./getPage";

describe("isPrivateIp", () => {
  it("집 안 주소는 막아요", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.10", "172.20.0.5", "169.254.169.254", "100.101.102.103", "::1", "fd7a:115c::1", "::ffff:192.168.1.1", "0.0.0.0"])
      expect(isPrivateIp(ip)).toBe(true);
  });
  it("공용 주소는 열어요", () => {
    for (const ip of ["8.8.8.8", "142.250.1.1", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateIp(ip)).toBe(false);
  });
  it("내부 주소나 localhost로는 요청하지 않아요", async () => {
    await expect(getPage("http://127.0.0.1:1/")).rejects.toThrow("내부");
    await expect(getPage("http://localhost:1/")).rejects.toThrow("내부");
  });
});
