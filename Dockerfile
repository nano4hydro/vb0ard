FROM node:20-alpine
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
RUN date -u +"%Y-%m-%d %H:%M UTC" > build.txt && mkdir -p /data /library
ENV PORT=8080 DATA_DIR=/data NODE_ENV=production
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
