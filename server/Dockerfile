FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save tsx@4
COPY src ./src
COPY tsconfig.json ./
ENV NODE_ENV=production
EXPOSE 8787
# The API by default; run the agent from the same image with: npx tsx src/agent/main.ts
CMD ["npx", "tsx", "src/main.ts"]
