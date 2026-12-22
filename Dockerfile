# Build a small static Go binary that serves the embedded web app.
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY main.go ./
COPY web ./web
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /billdesk .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /billdesk /billdesk
ENV PORT=8080
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/billdesk"]
