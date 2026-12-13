FROM node:24-bookworm-slim AS ui
WORKDIR /src
COPY web/package*.json web/
RUN npm --prefix web ci
COPY web web
COPY logo logo
RUN npm --prefix web run build

FROM golang:1.26-bookworm AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY internal internal
COPY web/embed.go web/
COPY --from=ui /src/web/dist web/dist
RUN CGO_ENABLED=0 go build -trimpath -o /regyre ./cmd/regyre

FROM scratch
COPY --from=builder /regyre /regyre
USER 65532:65532
ENTRYPOINT ["/regyre","--container"]
