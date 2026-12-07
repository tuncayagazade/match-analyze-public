FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json

RUN npm ci

COPY apps/api apps/api
COPY infra infra
COPY packages packages

RUN npm run db:generate --workspace @match-analyze/db
RUN npm run build --workspace @match-analyze/api

EXPOSE 4000
CMD ["npm", "run", "dev", "--workspace", "@match-analyze/api"]
