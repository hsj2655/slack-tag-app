FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force
COPY index.js ./
ENV DATA_DIR=/data
VOLUME /data
CMD ["node", "index.js"]
