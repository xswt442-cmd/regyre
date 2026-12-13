.PHONY: run migrate test race build web docs

run: web
	go run ./cmd/regyre

migrate:
	go run ./cmd/regyre migrate

test:
	go vet ./...
	go test -count=1 ./...

race:
	go test -race -count=1 ./...

build: web
	CGO_ENABLED=0 go build -o bin/ ./cmd/regyre

web:
	npm --prefix web ci
	npm --prefix web run lint
	npm --prefix web run typecheck
	npm --prefix web run build

docs:
	node .agents/skills/mydocs/scripts/lint-docs.mjs README.md README.en.md docs --strict
	node .agents/skills/myshuohua/scripts/lint-shuohua.mjs README.md README.en.md CHANGELOG.md docs --strict
