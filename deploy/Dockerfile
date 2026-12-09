# Runs the monitor as a password-protected web dashboard (server mode).
#   docker build -f deploy/Dockerfile -t macd-monitor .
#   docker run -p 8080:8080 -e DASHBOARD_PASSWORD=change-me macd-monitor
FROM oven/bun:1.4.4-slim

ENV TZ=Asia/Kolkata \
    HOST=0.0.0.0 \
    PORT=8080 \
    MACD_DATA_DIR=/data

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data
RUN mkdir -p /data && chown bun:bun /data

EXPOSE 8080
USER bun
CMD ["bun", "src/main.js", "--background"]
