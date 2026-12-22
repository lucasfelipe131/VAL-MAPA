# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# polygon-clipping: desiste do laço infinito em menos de 1 s, não em ~7 s (lido ao carregar; veja server/limite-recorte.js)
ENV POLYGON_CLIPPING_MAX_SWEEPLINE_SEGMENTS=100000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.js ./
COPY server ./server
COPY scripts ./scripts
COPY database ./database
COPY public ./public
COPY data ./data
RUN mkdir -p /app/.data && chown -R node:node /app
USER node
EXPOSE 8080
CMD ["npm","start"]
