FROM node:22-alpine

# chromium: Urkunden-PDFs (Puppeteer) · mongodb-tools: Backup/Restore aus der App
RUN apk add --no-cache chromium mongodb-tools ttf-freefont

ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .

# Verzeichnisse, in die die App schreibt (in compose.yaml als Volumes eingehängt)
RUN mkdir -p backup public/teamlogos public/teampictures public/certificates public/presentations \
       public/images/carousel src/static/sounds \
    && chown -R node:node backup public src/static/sounds

USER node
EXPOSE 3000 2053
CMD ["node", "index.js"]
