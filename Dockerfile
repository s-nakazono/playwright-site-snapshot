# ベースとなるDockerイメージを指定 
# Playwright https://playwright.dev/docs/docker
FROM mcr.microsoft.com/playwright:v1.50.1-jammy 

# ワーキングディレクトリを設定
WORKDIR /app

# 必要なパッケージをインストール
RUN npm init -y
RUN npm install playwright@1.50.1 iconv-lite diff json2csv

# スクリプトをコピー
COPY ./script /app/script

WORKDIR /app/script

# コンテナ起動時に実行するコマンドを設定
CMD ["/bin/bash"]