"""Anonymous, read-only Tieba access; no login, writes, or arbitrary URLs."""
import asyncio
import json
import re
import sys


def request(args):
    if not isinstance(args, dict) or set(args) != {"mode", "query"}:
        raise ValueError("invalid request")
    mode, query = args["mode"], args["query"]
    if not isinstance(query, str):
        raise ValueError("invalid query")
    query = query.strip()
    if mode == "threads":
        if not 1 <= len(query) <= 30 or any(ord(c) < 32 or ord(c) == 127 for c in query):
            raise ValueError("invalid forum")
    elif mode == "post":
        if not re.fullmatch(r"[1-9][0-9]{0,18}", query) or int(query) > 9223372036854775807:
            raise ValueError("invalid thread id")
    else:
        raise ValueError("invalid mode")
    return mode, query


async def read(args):
    import aiotieba

    mode, query = request(args)
    async with aiotieba.Client() as client:
        if mode == "threads":
            result = await client.get_threads(query, pn=1, rn=10)
            if result.err:
                raise RuntimeError("public read failed")
            items = [{"id": str(t.tid), "title": str(t.title or "")[:200],
                      "summary": str(t.text or "")[:500],
                      "url": "https://tieba.baidu.com/p/" + str(t.tid)}
                     for t in list(result)[:5] if str(t.tid).isascii() and str(t.tid).isdecimal()]
        else:
            result = await client.get_posts(int(query), pn=1, rn=5)
            if result.err:
                raise RuntimeError("public read failed")
            items = [{"floor": int(p.floor), "text": str(p.text or "")[:1000]}
                     for p in list(result)[:5]]
        return {"mode": mode, "query": query, "url": "https://tieba.baidu.com/p/" + query if mode == "post" else None, "items": items}


def main():
    try:
        result = asyncio.run(asyncio.wait_for(read(json.loads(sys.argv[1])), timeout=20))
        print(json.dumps(result, ensure_ascii=False))
    except Exception:
        print(json.dumps({"error": "公开内容读取失败：请检查输入、网络和依赖，或稍后重试。"}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
