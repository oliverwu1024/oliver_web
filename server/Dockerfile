# The same steps on Railway and on a developer's computer. The result holds the
# program, certificate authorities and nothing else: no shell, no root user.
FROM rust:1.100-slim-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY data ./data
RUN cargo build --release --locked

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /app/target/release/desk-server /desk-server
CMD ["/desk-server"]
