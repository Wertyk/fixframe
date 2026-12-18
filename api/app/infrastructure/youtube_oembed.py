import asyncio
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class YouTubeOEmbed:
    transport: httpx.AsyncBaseTransport | None = None

    async def available(self, video_id: str) -> bool:
        try:
            async with (
                asyncio.timeout(5),
                httpx.AsyncClient(transport=self.transport, trust_env=False) as client,
            ):
                response = await client.get(
                    "https://www.youtube.com/oembed",
                    params={"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"},
                )
                return response.status_code == 200
        except TimeoutError, httpx.HTTPError, OSError:
            return False
