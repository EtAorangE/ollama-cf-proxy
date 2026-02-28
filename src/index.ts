/**
 * Ollama Cloudflare Worker 代理
 *
 * 将内网 Ollama 服务通过 Cloudflare Tunnel 暴露为 OpenAI 兼容 API
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { streamSSE } from 'hono/streaming';

// 环境变量类型定义
interface Env {
  // Ollama 服务地址（通过 Tunnel 暴露）
  OLLAMA_HOST: string;
  // 可选：API Key 认证
  API_KEY?: string;
}

// OpenAI 兼容的请求类型
interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stream?: boolean;
  stop?: string | string[];
  frequency_penalty?: number;
  presence_penalty?: number;
}

// Ollama API 请求类型
interface OllamaChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  options?: {
    temperature?: number;
    num_predict?: number;
    top_p?: number;
    stop?: string[];
    repeat_penalty?: number;
  };
}

// Ollama 响应类型
interface OllamaChatResponse {
  model: string;
  created_at: string;
  message: {
    role: string;
    content: string;
  };
  done: boolean;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
}

// 创建 Hono 应用
const app = new Hono<{ Bindings: Env }>();

// 中间件
app.use('*', logger());
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

// API Key 认证中间件（可选）
app.use('*', async (c, next) => {
  const requiredApiKey = c.env.API_KEY;

  if (requiredApiKey) {
    const authHeader = c.req.header('Authorization');
    const providedApiKey = authHeader?.replace('Bearer ', '');

    if (!providedApiKey || providedApiKey !== requiredApiKey) {
      return c.json({
        error: {
          message: 'Invalid or missing API key',
          type: 'authentication_error',
          code: 'invalid_api_key'
        }
      }, 401);
    }
  }

  await next();
});

// 健康检查端点
app.get('/', (c) => {
  return c.json({
    status: 'ok',
    service: 'Ollama Proxy',
    version: '1.0.0',
    description: 'OpenAI-compatible API for Ollama via Cloudflare Tunnel',
    endpoints: {
      chat: '/v1/chat/completions',
      models: '/v1/models',
      embeddings: '/v1/embeddings',
      health: '/'
    }
  });
});

// 获取 Ollama 基础 URL
function getOllamaHost(env: Env): string {
  return env.OLLAMA_HOST || 'http://localhost:11434';
}

// 模型列表端点
app.get('/v1/models', async (c) => {
  const ollamaHost = getOllamaHost(c.env);

  try {
    const response = await fetch(`${ollamaHost}/api/tags`);

    if (!response.ok) {
      throw new Error(`Ollama error: ${response.status}`);
    }

    const data = await response.json() as { models: Array<{ name: string; modified_at: string; size: number }> };

    const models = data.models?.map(model => ({
      id: model.name,
      object: 'model',
      created: new Date(model.modified_at || Date.now()).getTime() / 1000,
      owned_by: 'ollama',
      size: model.size,
    })) || [];

    return c.json({
      object: 'list',
      data: models,
    });

  } catch (error) {
    console.error('Failed to fetch models:', error);

    // 返回空列表而不是错误，方便前端使用
    return c.json({
      object: 'list',
      data: [],
      error: error instanceof Error ? error.message : 'Failed to connect to Ollama',
    });
  }
});

// 聊天补全端点
app.post('/v1/chat/completions', async (c) => {
  const ollamaHost = getOllamaHost(c.env);

  try {
    const body = await c.req.json<ChatCompletionRequest>();

    // 验证请求
    if (!body.messages || body.messages.length === 0) {
      return c.json({
        error: {
          message: 'messages is required and cannot be empty',
          type: 'invalid_request_error',
          code: 'invalid_messages'
        }
      }, 400);
    }

    // 构建 Ollama 请求
    const ollamaRequest: OllamaChatRequest = {
      model: body.model,
      messages: body.messages,
      stream: body.stream ?? false,
      options: {
        temperature: body.temperature,
        num_predict: body.max_tokens,
        top_p: body.top_p,
        stop: typeof body.stop === 'string' ? [body.stop] : body.stop,
        repeat_penalty: body.frequency_penalty,
      },
    };

    // 移除 undefined 选项
    if (ollamaRequest.options) {
      Object.keys(ollamaRequest.options).forEach(key => {
        if (ollamaRequest.options![key as keyof typeof ollamaRequest.options] === undefined) {
          delete ollamaRequest.options![key as keyof typeof ollamaRequest.options];
        }
      });
    }

    // 处理流式响应
    if (body.stream) {
      return streamSSE(c, async (stream) => {
        const response = await fetch(`${ollamaHost}/api/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(ollamaRequest),
        });

        if (!response.ok) {
          const errorText = await response.text();
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({
              error: {
                message: `Ollama error: ${response.status}`,
                details: errorText,
              }
            }),
          });
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({ error: 'No response body' }),
          });
          return;
        }

        const decoder = new TextDecoder();
        let buffer = '';
        const chatId = `chatcmpl-${Date.now()}`;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim()) continue;

              try {
                const ollamaResp: OllamaChatResponse = JSON.parse(line);

                // 转换为 OpenAI 格式
                const openaiChunk = {
                  id: chatId,
                  object: 'chat.completion.chunk',
                  created: Math.floor(Date.now() / 1000),
                  model: body.model,
                  choices: [{
                    index: 0,
                    delta: {
                      content: ollamaResp.message?.content || '',
                    },
                    finish_reason: ollamaResp.done ? 'stop' : null,
                  }],
                };

                await stream.writeSSE({
                  event: 'message',
                  data: JSON.stringify(openaiChunk),
                });

                if (ollamaResp.done) {
                  await stream.writeSSE({
                    event: 'message',
                    data: '[DONE]',
                  });
                }
              } catch (e) {
                // 忽略解析错误
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      });
    }

    // 非流式响应
    const response = await fetch(`${ollamaHost}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(ollamaRequest),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Ollama API Error:', response.status, errorText);

      return c.json({
        error: {
          message: `Ollama error: ${response.status}`,
          type: 'api_error',
          code: 'ollama_api_error',
          details: errorText,
        }
      }, response.status as 400 | 401 | 403 | 404 | 500 | 502 | 503);
    }

    const data = await response.json() as OllamaChatResponse;

    // 转换为 OpenAI 格式
    return c.json({
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: data.message?.content || '',
        },
        finish_reason: 'stop',
      }],
      usage: {
        prompt_tokens: data.prompt_eval_count || 0,
        completion_tokens: data.eval_count || 0,
        total_tokens: (data.prompt_eval_count || 0) + (data.eval_count || 0),
      },
    });

  } catch (error) {
    console.error('Request processing error:', error);

    return c.json({
      error: {
        message: error instanceof Error ? error.message : 'Internal server error',
        type: 'internal_error',
        code: 'internal_error',
      }
    }, 500);
  }
});

// 嵌入端点
app.post('/v1/embeddings', async (c) => {
  const ollamaHost = getOllamaHost(c.env);

  try {
    const body = await c.req.json<{ model: string; input: string | string[] }>();

    if (!body.input) {
      return c.json({
        error: {
          message: 'input is required',
          type: 'invalid_request_error',
          code: 'invalid_input'
        }
      }, 400);
    }

    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    const embeddings: Array<{ object: string; index: number; embedding: number[] }> = [];

    for (let i = 0; i < inputs.length; i++) {
      const response = await fetch(`${ollamaHost}/api/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: body.model,
          prompt: inputs[i],
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        return c.json({
          error: {
            message: `Ollama error: ${response.status}`,
            details: errorText,
          }
        }, response.status as 400 | 401 | 403 | 404 | 500 | 502 | 503);
      }

      const data = await response.json() as { embedding: number[] };
      embeddings.push({
        object: 'embedding',
        index: i,
        embedding: data.embedding || [],
      });
    }

    return c.json({
      object: 'list',
      data: embeddings,
      model: body.model,
      usage: {
        prompt_tokens: 0,
        total_tokens: 0,
      },
    });

  } catch (error) {
    console.error('Embedding error:', error);
    return c.json({
      error: {
        message: error instanceof Error ? error.message : 'Internal server error',
        type: 'internal_error',
      }
    }, 500);
  }
});

// 错误处理
app.notFound((c) => {
  return c.json({
    error: {
      message: 'Not found',
      type: 'not_found',
      code: 'not_found',
    }
  }, 404);
});

app.onError((err, c) => {
  console.error('Unhandled error:', err);
  return c.json({
    error: {
      message: err.message,
      type: 'internal_error',
      code: 'internal_error',
    }
  }, 500);
});

// 导出 Worker
export default app;
