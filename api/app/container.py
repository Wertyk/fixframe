from fastapi import FastAPI
from pydantic import TypeAdapter

from app.application.paid_calls import PaidCalls
from app.application.parts import FindParts
from app.application.pros import FindPros
from app.application.screen import FixMarkup, GenerateScreen
from app.application.video_moments import FindVideoMoments
from app.domain.parts import Part
from app.domain.pros import Pro
from app.domain.video_moments import Subtitle, Video, VideoMoment
from app.infrastructure.monid.client import MonidClient
from app.infrastructure.monid.litescrape import HOME_DEPOT, WALMART, LitescrapeCatalog
from app.infrastructure.monid.pros import LOCAL_FINDER, MAPS, MonidDirectory
from app.infrastructure.monid.videos import MonidSubtitles, MonidVideoSearch
from app.infrastructure.ollama.moments import OllamaMomentPicker
from app.infrastructure.ollama.screen import OllamaScreenModel
from app.infrastructure.settings import OllamaSettings, Settings
from app.infrastructure.sqlite.store import SQLiteCache, SQLiteSpendLedger, SQLiteTranscriptBudget
from app.infrastructure.youtube_oembed import YouTubeOEmbed
from app.presentation.health import router as health_router
from app.presentation.parts import parts_router
from app.presentation.pros import pros_router
from app.presentation.screen import screen_router
from app.presentation.video_moments import video_moments_router


def configure(app: FastAPI) -> None:
    app.include_router(health_router, prefix="/api")
    ollama = OllamaSettings()
    model = OllamaScreenModel.from_settings(ollama)
    app.include_router(screen_router(GenerateScreen(model), FixMarkup(model)), prefix="/api")

    settings = Settings()
    provider = MonidClient(settings.monid_api_key)
    ledger = SQLiteSpendLedger(settings.monid_db_path)

    def calls[T](items: type[tuple[T, ...]]) -> PaidCalls[T]:
        return PaidCalls(
            provider=provider,
            cache=SQLiteCache[T](settings.monid_db_path, TypeAdapter(items)),
            ledger=ledger,
            daily_limit=settings.monid_daily_limit_micro_dollars,
        )

    parts = calls(tuple[Part, ...])
    catalogs = tuple(
        LitescrapeCatalog(parts, store, settings.monid_parts_timeout_seconds)
        for store in (WALMART, HOME_DEPOT)
    )
    app.include_router(parts_router(FindParts(catalogs)), prefix="/api")

    pros = calls(tuple[Pro, ...])
    directories = tuple(MonidDirectory(pros, source) for source in (MAPS, LOCAL_FINDER))
    app.include_router(pros_router(FindPros(directories)), prefix="/api")

    videos = calls(tuple[Video, ...])
    find_moments = FindVideoMoments(
        search=MonidVideoSearch(videos),
        fallback=MonidVideoSearch(videos, paid=True),
        embed=YouTubeOEmbed(),
        subtitles=MonidSubtitles(calls(tuple[Subtitle, ...])),
        picker=OllamaMomentPicker(ollama),
        budget=SQLiteTranscriptBudget(settings.monid_db_path),
        matches=SQLiteCache[VideoMoment](
            settings.monid_db_path, TypeAdapter(tuple[VideoMoment, ...])
        ),
    )
    app.include_router(video_moments_router(find_moments), prefix="/api")
