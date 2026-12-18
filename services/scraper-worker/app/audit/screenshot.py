"""Screenshot mobile (Playwright, iPhone) para o card do Cavalo de Troia."""

import asyncio
from typing import Any

from playwright.async_api import Browser, Error as PwError, Playwright, async_playwright

from ..config import settings


class Screenshotter:
    def __init__(self) -> None:
        self._pw: Playwright | None = None
        self._browser: Browser | None = None
        self._sem = asyncio.Semaphore(settings().max_browser_contexts)
        self._lock = asyncio.Lock()

    async def _ensure(self) -> Browser:
        async with self._lock:
            if self._browser is None or not self._browser.is_connected():
                self._pw = self._pw or await async_playwright().start()
                self._browser = await self._pw.chromium.launch(
                    executable_path=settings().chromium_path or None,
                    args=["--no-sandbox", "--disable-dev-shm-usage"],
                )
            return self._browser

    async def capture(self, url: str) -> tuple[bytes | None, dict[str, Any]]:
        """PNG 390x844 @2x do primeiro scroll + métricas (tempo de carga, status, título)."""
        browser = await self._ensure()
        async with self._sem:
            device = self._pw.devices["iPhone 15"] if self._pw else {}
            ctx = await browser.new_context(**device, locale="pt-BR", timezone_id="America/Sao_Paulo")
            page = await ctx.new_page()
            meta: dict[str, Any] = {"url": url}
            try:
                loop = asyncio.get_running_loop()
                t0 = loop.time()
                resp = await page.goto(url, wait_until="domcontentloaded", timeout=25_000)
                try:
                    await page.wait_for_load_state("networkidle", timeout=6_000)
                except PwError:
                    pass
                meta["load_ms"] = int((loop.time() - t0) * 1000)
                meta["http_status"] = resp.status if resp else None
                meta["final_url"] = page.url
                meta["title"] = (await page.title())[:160]
                meta["viewport_overflow"] = await page.evaluate(
                    "document.documentElement.scrollWidth > window.innerWidth + 4"
                )
                png = await page.screenshot(type="png", full_page=False)
                return png, meta
            except PwError as exc:
                meta["error"] = str(exc).splitlines()[0][:200]
                return None, meta
            finally:
                await ctx.close()

    async def close(self) -> None:
        if self._browser:
            await self._browser.close()
        if self._pw:
            await self._pw.stop()
