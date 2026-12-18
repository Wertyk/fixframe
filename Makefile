.PHONY: check check-api check-web install-web dev-api dev-web

check: check-api check-web

check-api:
	cd api && uv lock --check
	cd api && uv run --locked ruff check
	cd api && uv run --locked ruff format --check
	cd api && uv run --locked mypy
	cd api && uv run --locked lint-imports --no-logo
	cd api && uv run --locked pytest

ifdef TMPDIR
# Give pnpm a writable location for store locks when no runtime directory is set.
check-web dev-web install-web: export XDG_RUNTIME_DIR ?= $(TMPDIR)
endif

install-web:
	cd web && pnpm install --frozen-lockfile

check-web: install-web
	cd web && pnpm run check-generated
	cd web && pnpm run lint
	cd web && pnpm run typecheck
	cd web && pnpm run layers
	cd web && pnpm run test
	cd web && pnpm run build

# Paid calls share in-flight requests only within a single API worker.
dev-api:
	cd api && uv run --locked uvicorn app.main:app --workers 1 --reload

dev-web: install-web
	cd web && pnpm run dev
