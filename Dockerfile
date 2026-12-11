FROM node:24-slim
WORKDIR /app
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN npm ci && npm run build
ENV NODE_ENV=production PORT=7860 API_PORT=4000 DATA_DIR=/home/node/data
EXPOSE 7860
CMD ["npm", "start"]
