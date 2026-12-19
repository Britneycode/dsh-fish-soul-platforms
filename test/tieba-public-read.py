import asyncio
import importlib.util
from pathlib import Path
import sys
import types
import unittest

path = Path(__file__).resolve().parents[1] / 'plugins/tieba-public-read/read_public.py'
spec = importlib.util.spec_from_file_location('tieba_public_reader', path)
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)

class Result(list):
    err = None

class Client:
    async def __aenter__(self): return self
    async def __aexit__(self, *_): return None
    async def get_threads(self, query, pn, rn):
        assert (query, pn, rn) == ('python', 1, 10)
        return Result([types.SimpleNamespace(tid=123, title='标题', text='摘要')])
    async def get_posts(self, tid, pn, rn):
        assert (tid, pn, rn) == (123, 1, 5)
        return Result([types.SimpleNamespace(floor=1, text='正文')])

class Tests(unittest.TestCase):
    def test_invalid_input(self):
        for args in [None, {}, {'mode':'post','query':'1;bad'}, {'mode':'post','query':'0'}, {'mode':'threads','query':'x\ny'}]:
            with self.assertRaises(ValueError): reader.request(args)
    def test_read_mapping(self):
        old = sys.modules.get('aiotieba')
        sys.modules['aiotieba'] = types.SimpleNamespace(Client=Client)
        try:
            threads = asyncio.run(reader.read({'mode':'threads','query':'python'}))
            post = asyncio.run(reader.read({'mode':'post','query':'123'}))
            self.assertEqual(threads['items'][0]['url'], 'https://tieba.baidu.com/p/123')
            self.assertEqual(threads['items'][0]['summary'], '摘要')
            self.assertEqual(post['url'], 'https://tieba.baidu.com/p/123')
            self.assertEqual(post['items'][0], {'floor':1, 'text':'正文'})
        finally:
            if old is None: del sys.modules['aiotieba']
            else: sys.modules['aiotieba'] = old

if __name__ == '__main__': unittest.main()
