#!/bin/sh
# Jott 私有文档加密打包 / 还原
#
# 用途：docs/phase1/private/ 里的学习与求职材料不想进 git，
# 需要云同步/备份时可用 pack 加密打包成 docs/phase1/private.enc.zip 后提交。
#
#   pack   把 private/ 目录加密成 private.enc.zip（交互式输入密码）
#   unpack 把 private.enc.zip 解密还原到 private/
#
# 依赖：tar + openssl（macOS 自带，AES-256-CBC + PBKDF2）。
# 注意：密码只由你掌握，丢失无法恢复；换密码后旧归档要重新 pack。

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/docs/phase1/private"
OUT="$ROOT/docs/phase1/private.enc.zip"

if [ -n "${DOCS_PRIVATE_PASS:-}" ]; then
  PASS_ARGS="-pass pass:$DOCS_PRIVATE_PASS"
else
  PASS_ARGS=""
fi

case "${1:-}" in
  pack)
    [ -d "$SRC" ] || { echo "目录不存在：${SRC}" >&2; exit 1; }
    tar -C "$(dirname "$SRC")" -czf - private | \
      openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt $PASS_ARGS -out "${OUT}"
    echo "已生成 ${OUT}，可 git add 提交；密码请自行妥善保存"
    ;;
  unpack)
    [ -f "$OUT" ] || { echo "未找到 ${OUT}" >&2; exit 1; }
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 $PASS_ARGS -in "$OUT" | \
      tar -C "$(dirname "$SRC")" -xzf -
    echo "已还原到 ${SRC}"
    ;;
  *)
    echo "用法: $0 pack | unpack" >&2
    exit 1
    ;;
esac
