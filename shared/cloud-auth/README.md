# cloud-auth

Jott 云函数共用的服务端身份与鉴权源码，无第三方依赖。

这个目录不在 `cloudfunctions/` 下，不会随单个云函数上传。修改后运行：

```bash
node scripts/sync-cloud-auth.js
```

生成到各云函数的 `vendor/cloud-auth/` 副本需要一并提交。`node scripts/sync-cloud-auth.js --check` 会校验副本是否与源码一致。

不要把 openid、手机号、验证码或完整身份文档写入日志；客户端传入的身份字段永远不能作为可信输入。
