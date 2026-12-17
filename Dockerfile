# Playwright base image ships Node and Chromium; its version must match the "playwright" package version.
FROM mcr.microsoft.com/playwright:v1.49.1-noble

WORKDIR /app

# The image only runs the headless server; don't download the desktop app's Electron binary.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
RUN mkdir -p /app/data && chown pwuser:pwuser /app/data
USER pwuser
EXPOSE 7900
CMD ["node", "dist/src/server.js"]
