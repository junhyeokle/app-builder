FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY core.js server.js ./
USER node
EXPOSE 8787
CMD ["node", "server.js"]
