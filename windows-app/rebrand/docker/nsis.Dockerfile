# My Agent build image for the NSIS installer (Debian with the nsis package).
FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends nsis \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /work
