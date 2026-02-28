# 🚀 Ollama Cloudflare 代理

将**内网 Ollama 服务**通过 Cloudflare Tunnel 暴露为 **OpenAI 兼容 API**。

## ✨ 特性

- 🌐 **内网穿透** - 无需公网 IP，通过 Cloudflare Tunnel 暴露服务
- 🔄 **OpenAI 兼容** - 无缝对接现有应用
- 📡 **流式输出** - 支持 SSE 流式响应
- 🔐 **可选认证** - 支持 API Key 认证
- 🆓 **完全免费** - Cloudflare Workers + Tunnel 免费额度充足

---

## 📐 架构图

```
┌────────────┐     ┌──────────────┐     ┌─────────────┐     ┌──────────────┐
│   用户      │ ──→ │ CF Workers   │ ──→ │ CF Tunnel   │ ──→ │   Ollama     │
│ (任意网络)  │ ←── │ (OpenAI API) │ ←── │ (内网穿透)   │ ←── │ (内网服务器)  │
└────────────┘     └──────────────┘     └─────────────┘     └──────────────┘
                         ↑                      ↑
                    公网访问              服务器主动建立连接
                                          (无需公网IP!)
```

---

## 🚀 快速开始

### 第一步：准备 Ollama 服务器

在**内网服务器**上安装并运行 Ollama：

```bash
# Linux 安装 Ollama
curl -fsSL https://ollama.com/install.sh | sh

# 启动 Ollama 服务
ollama serve

# 拉取模型
ollama pull llama3.2
ollama pull qwen2.5
```

验证 Ollama 运行正常：

```bash
curl http://localhost:11434/api/tags
```

---

### 第二步：配置 Cloudflare Tunnel

在**内网服务器**上安装 cloudflared：

```bash
# Debian/Ubuntu
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o cloudflared
chmod +x cloudflared
sudo mv cloudflared /usr/local/bin/

# 验证安装
cloudflared --version
```

登录 Cloudflare：

```bash
cloudflared tunnel login
```

创建 Tunnel：

```bash
# 创建名为 ollama 的 Tunnel
cloudflared tunnel create ollama

# 记下输出的 Tunnel ID，类似：
# Tunnel credentials written to /root/.cloudflared/<Tunnel-ID>.json
# Created tunnel ollama with id: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

配置 DNS（将 Tunnel 绑定到域名）：

```bash
# 替换为你的域名和 Tunnel ID
cloudflared tunnel route dns ollama ollama.yourdomain.com
```

创建配置文件 `~/.cloudflared/config.yml`：

```yaml
tunnel: <你的-Tunnel-ID>
credentials-file: /root/.cloudflared/<你的-Tunnel-ID>.json

ingress:
  - hostname: ollama.yourdomain.com
    service: http://localhost:11434
  - service: http_status:404
```

启动 Tunnel：

```bash
# 前台运行（测试用）
cloudflared tunnel run ollama

# 后台运行（生产用）
cloudflared tunnel run ollama &
```

验证 Tunnel：

```bash
# 从任意网络访问
curl https://ollama.yourdomain.com/api/tags
```

---

### 第三步：部署 Worker

克隆项目：

```bash
git clone https://github.com/EtAorangE/ollama-cf-proxy.git
cd ollama-cf-proxy
bun install
```

配置环境变量：

```bash
# 创建开发环境配置
cp .dev.vars.example .dev.vars

# 编辑 .dev.vars
OLLAMA_HOST=https://ollama.yourdomain.com
API_KEY=your-secret-key  # 可选
```

登录 Cloudflare：

```bash
bunx wrangler login
```

设置生产环境变量：

```bash
# 设置 Ollama 地址
bunx wrangler secret put OLLAMA_HOST
# 输入：https://ollama.yourdomain.com

# 可选：设置 API Key
bunx wrangler secret put API_KEY
# 输入：your-secret-key
```

部署：

```bash
bun run deploy
```

---

### 第四步：测试 API

```bash
# 替换为你的 Worker 地址
WORKER_URL=https://ollama-proxy.your-subdomain.workers.dev

# 测试模型列表
curl $WORKER_URL/v1/models

# 测试聊天
curl -X POST $WORKER_URL/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-secret-key" \
  -d '{
    "model": "llama3.2",
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

---

## 📡 API 端点

| 端点 | 方法 | 说明 |
|------|------|------|
| `/` | GET | 健康检查 |
| `/v1/models` | GET | 模型列表 |
| `/v1/chat/completions` | POST | 聊天补全 |
| `/v1/embeddings` | POST | 文本嵌入 |

---

## 🔌 SDK 集成

### OpenAI Python SDK

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://your-worker.workers.dev/v1",
    api_key="your-secret-key"  # 或任意值（如果未设置认证）
)

response = client.chat.completions.create(
    model="llama3.2",
    messages=[{"role": "user", "content": "Hello!"}]
)

print(response.choices[0].message.content)
```

### LangChain

```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    base_url="https://your-worker.workers.dev/v1",
    api_key="your-secret-key",
    model="llama3.2"
)

response = llm.invoke("Hello!")
```

### JavaScript/TypeScript

```typescript
const response = await fetch('https://your-worker.workers.dev/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer your-secret-key'
  },
  body: JSON.stringify({
    model: 'llama3.2',
    messages: [{ role: 'user', content: 'Hello!' }],
  }),
});

const data = await response.json();
console.log(data.choices[0].message.content);
```

---

## 🔧 常见问题

### Q: Tunnel 连接失败？

检查 cloudflared 是否运行：

```bash
ps aux | grep cloudflared
```

查看日志：

```bash
cloudflared tunnel info ollama
```

### Q: Worker 连接超时？

Ollama 推理可能较慢，调整 Worker 超时：

```toml
# wrangler.toml
[limits]
cpu_ms = 60000  # 60秒
```

### Q: 如何添加多个模型？

在 Ollama 服务器上拉取：

```bash
ollama pull llama3.2
ollama pull qwen2.5
ollama pull deepseek-r1
```

### Q: 如何设置开机自启？

创建 systemd 服务：

```bash
# /etc/systemd/system/cloudflared.service
[Unit]
Description=Cloudflare Tunnel
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel run ollama
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable cloudflared
sudo systemctl start cloudflared
```

---

## 📋 完整部署清单

- [ ] 内网服务器安装 Ollama
- [ ] 内网服务器安装 cloudflared
- [ ] 创建 Cloudflare Tunnel
- [ ] 配置 DNS 解析
- [ ] 部署 Cloudflare Worker
- [ ] 设置环境变量
- [ ] 测试 API 连通性

---

## 📄 License

MIT
