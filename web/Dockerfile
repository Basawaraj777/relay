FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
# Only ${PRIVATE_IP} is replaced in the template; nginx's own $variables are left alone.
ENV PRIVATE_IP=127.0.0.1 NGINX_ENVSUBST_FILTER=^PRIVATE_IP$
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
