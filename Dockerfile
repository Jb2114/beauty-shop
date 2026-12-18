# Used by Railway (see railway.json) and any host that runs containers.
# Runs as root because host volumes (like Railway's) are mounted as root.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /data
EXPOSE 3000
CMD ["npm", "start"]
