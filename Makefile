.PHONY: help setup install dev dev-web dev-server \
       build clean test lint check-types \
       docker-build docker-up docker-down docker-logs docker-restart \
       smoke-test rollback \
       db-seed

# Default target
help: ## Show all available commands
	@echo ""
	@echo "  LOAR — Development Commands"
	@echo "  ==========================="
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
	  awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2}'
	@echo ""

# ---- Setup ----

setup: ## First-time project setup (runs setup.sh)
	@bash setup.sh

install: ## Install all dependencies
	pnpm install

# ---- Development ----

dev: ## Start all services (web + server)
	pnpm dev

dev-local: ## Start full local stack (redis + persistent Firestore emulator + apps)
	@bash scripts/dev-local.sh

dev-local-seed: ## Same as dev-local, but re-seed sample data first
	@bash scripts/dev-local.sh --seed

dev-web: ## Start web app only (port 3001)
	pnpm dev:web

dev-server: ## Start server only (port 3000)
	pnpm dev:server

# ---- Build ----

build: ## Build all apps
	pnpm build

clean: ## Clean all build artifacts
	rm -rf apps/server/dist apps/web/dist

# ---- Testing ----

test: ## Run server and web unit tests
	pnpm -F server test
	pnpm -F web test:unit

# ---- Code Quality ----

lint: ## Run linting
	pnpm lint

check-types: ## Run TypeScript type checking across all apps
	pnpm check-types

# ---- Docker (server only; web deploys via Netlify) ----

docker-build: ## Build server containers
	docker compose build

docker-up: ## Start server in Docker (detached)
	docker compose up -d

docker-down: ## Stop Docker services
	docker compose down

docker-logs: ## Tail Docker logs (all services)
	docker compose logs -f

docker-restart: ## Rebuild and restart Docker services
	docker compose down
	docker compose build
	docker compose up -d

docker-health: ## Check health of running services
	@curl -sf http://localhost:3000/health | python3 -m json.tool 2>/dev/null || echo "Server: not running"

smoke-test: ## Run post-deploy smoke tests against localhost
	@bash scripts/smoke-test.sh

rollback: ## Roll back to previous deploy (reads .loar-deploy for SHA)
	@bash scripts/rollback.sh

# ---- Database ----

db-seed: ## Seed Firestore with sample data
	pnpm -F server tsx scripts/seed.ts
