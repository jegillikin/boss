# BOSS for Cloudron.
#   cloudron install --location boss.jasonsbooksandcoffee.com   (builds on the server)
# /app/code is read-only at runtime; /app/data (localstorage addon) is persistent.

FROM node:22-bookworm-slim AS build
WORKDIR /app/code
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run web:build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production CLOUDRON=1 PORT=8000
WORKDIR /app/code
COPY --from=build /app/code/node_modules ./node_modules
COPY --from=build /app/code/dist ./dist
COPY package.json tsconfig.json start.sh ./
COPY src ./src
COPY db ./db
RUN chmod +x start.sh
EXPOSE 8000
CMD ["/app/code/start.sh"]
