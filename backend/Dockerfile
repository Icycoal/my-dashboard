# Stage 1: Build (dependency layer cached separately from source changes)
FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main() {}" > src/main.rs && cargo build --release && rm -rf src
COPY src ./src
RUN touch src/main.rs && cargo build --release

# Stage 2: Runtime (SQLite is bundled into the binary by sqlx)
FROM debian:bookworm-slim
# openjdk-17-jre-headless runs the IBKR Client Portal Gateway (a Java app the
# backend spawns itself — see routes/ibkr.rs).
RUN apt-get update && apt-get install -y ca-certificates openjdk-17-jre-headless && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/target/release/app ./app

ENV DATABASE_PATH=/app/data/db.sqlite
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

CMD ["./app"]
