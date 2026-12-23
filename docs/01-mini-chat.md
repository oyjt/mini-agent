# 01 · Mini Chat

学习目标：理解 LLM 是无状态请求；多轮历史由调用方管理。掌握 SSE 与异步迭代器，区分传输协议与业务事件。

## 执行流程

1. CLI 通过 pnpm dev 或 pnpm chat 启动，自动加载 .env，读取输入并构造 ChatSession。
2. Session 将上一轮完整历史和新 user message 交给 ModelProvider。
3. OpenAIProvider 发出 Chat Completions 请求，readSse 从字节流识别事件和多行 data。
4. Provider 把供应商响应转成 text-delta、usage、finish 事件。
5. CLI 立即输出文本；Session 仅在流完整结束后提交 user/assistant 到历史。

## 学习实验

- 运行测试，看拆分 UTF-8 字节、CRLF、流异常如何处理。
- 替换 ModelProvider 为固定响应的 Mock，Session 不需要变化。
- 观察第二轮请求的 messages，理解多轮对话不是模型自动保存历史。
- 取消流和模拟网络中断，确认下一轮不携带半途失败的回答。

## 第一阶段的边界

第一阶段仅支持 Chat Completions 文本消息；第二阶段已加入 Function Calling，使用 --chat-only 可复现第一阶段。重试、持久化、上下文预算及完整供应商兼容尚未实现。请求超时默认 120 秒。环境变量由使用者提供；不自动调用真实服务跑测试。

继续阅读 [02 · Mini Agent](02-mini-agent.md)，了解工具定义和有界 Agent Loop。
