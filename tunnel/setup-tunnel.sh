#!/bin/bash

# Ollama + Cloudflare Tunnel 一键配置脚本
# 在运行 Ollama 的内网服务器上执行

set -e

echo "🚀 Ollama Cloudflare Tunnel 配置脚本"
echo "======================================"

# 检查是否为 root 用户
if [ "$EUID" -ne 0 ]; then
  echo "❌ 请使用 root 用户运行此脚本"
  exit 1
fi

# 1. 安装 cloudflared
echo ""
echo "📦 步骤 1: 安装 cloudflared..."
if ! command -v cloudflared &> /dev/null; then
  curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared
  chmod +x /usr/local/bin/cloudflared
  echo "✅ cloudflared 安装完成"
else
  echo "✅ cloudflared 已安装"
fi

# 2. 检查 Ollama
echo ""
echo "🔍 步骤 2: 检查 Ollama..."
if curl -s http://localhost:11434/api/tags > /dev/null 2>&1; then
  echo "✅ Ollama 运行正常"
else
  echo "❌ Ollama 未运行，请先安装并启动 Ollama"
  echo "   安装命令: curl -fsSL https://ollama.com/install.sh | sh"
  echo "   启动命令: ollama serve"
  exit 1
fi

# 3. 登录 Cloudflare
echo ""
echo "🔐 步骤 3: 登录 Cloudflare..."
echo "即将打开浏览器进行授权..."
cloudflared tunnel login

# 4. 创建 Tunnel
echo ""
echo "📝 步骤 4: 创建 Tunnel..."
read -p "请输入 Tunnel 名称 (默认: ollama): " TUNNEL_NAME
TUNNEL_NAME=${TUNNEL_NAME:-ollama}

# 检查 Tunnel 是否已存在
if cloudflared tunnel list | grep -q "$TUNNEL_NAME"; then
  echo "⚠️  Tunnel '$TUNNEL_NAME' 已存在"
else
  cloudflared tunnel create "$TUNNEL_NAME"
  echo "✅ Tunnel 创建完成"
fi

# 获取 Tunnel ID
TUNNEL_ID=$(cloudflared tunnel list | grep "$TUNNEL_NAME" | awk '{print $1}')
echo "Tunnel ID: $TUNNEL_ID"

# 5. 配置 DNS
echo ""
echo "🌐 步骤 5: 配置 DNS..."
read -p "请输入你的域名 (例如: example.com): " DOMAIN
read -p "请输入子域名 (默认: ollama): " SUBDOMAIN
SUBDOMAIN=${SUBDOMAIN:-ollama}

FULL_DOMAIN="${SUBDOMAIN}.${DOMAIN}"
echo "完整域名: $FULL_DOMAIN"

cloudflared tunnel route dns "$TUNNEL_NAME" "$FULL_DOMAIN"
echo "✅ DNS 配置完成"

# 6. 创建配置文件
echo ""
echo "📄 步骤 6: 创建配置文件..."
CONFIG_DIR="/root/.cloudflared"
CONFIG_FILE="$CONFIG_DIR/config.yml"

mkdir -p "$CONFIG_DIR"

cat > "$CONFIG_FILE" << EOF
tunnel: $TUNNEL_ID
credentials-file: $CONFIG_DIR/$TUNNEL_ID.json

ingress:
  - hostname: $FULL_DOMAIN
    service: http://localhost:11434
  - service: http_status:404
EOF

echo "✅ 配置文件创建完成: $CONFIG_FILE"

# 7. 创建 systemd 服务
echo ""
echo "🔧 步骤 7: 创建系统服务..."
SERVICE_FILE="/etc/systemd/system/cloudflared-ollama.service"

cat > "$SERVICE_FILE" << EOF
[Unit]
Description=Cloudflare Tunnel for Ollama
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel run $TUNNEL_NAME
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable cloudflared-ollama
echo "✅ 系统服务创建完成"

# 8. 启动服务
echo ""
echo "🚀 步骤 8: 启动服务..."
systemctl start cloudflared-ollama
sleep 3

if systemctl is-active --quiet cloudflared-ollama; then
  echo "✅ 服务启动成功"
else
  echo "❌ 服务启动失败，请检查日志: journalctl -u cloudflared-ollama"
  exit 1
fi

# 完成
echo ""
echo "======================================"
echo "🎉 配置完成！"
echo ""
echo "📍 Ollama API 地址: https://$FULL_DOMAIN"
echo ""
echo "测试命令:"
echo "  curl https://$FULL_DOMAIN/api/tags"
echo ""
echo "下一步："
echo "  1. 部署 Cloudflare Worker"
echo "  2. 设置 OLLAMA_HOST=https://$FULL_DOMAIN"
echo ""
