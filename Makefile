.PHONY: run migrate test race build web docs

run: web
	go run ./cmd/regyre

migrate: web
	go run ./cmd/regyre migrate

test: web
	go vet ./...
	go test -p 1 -count=1 ./...

race: web
	CGO_ENABLED=1 go test -race -p 1 -count=1 ./...

build: export CGO_ENABLED = 0
build: web
	go build -o bin/ ./cmd/regyre

web/node_modules/.package-lock.json: web/package-lock.json
	npm --prefix web ci
	@touch web/node_modules/.package-lock.json

web: web/node_modules/.package-lock.json
	npm --prefix web run lint
	npm --prefix web run typecheck
	npm --prefix web run test
	npm --prefix web run build

docs:
	node .agents/skills/mydocs/scripts/lint-docs.mjs README.md README.en.md docs --strict
	node .agents/skills/myshuohua/scripts/lint-shuohua.mjs README.md README.en.md CHANGELOG.md docs --strict
