from fastapi import FastAPI

from app.container import configure


def create_app() -> FastAPI:
    application = FastAPI(title="FixFrame")
    configure(application)
    return application


app = create_app()
