"""一次性改写源码里的 CSS 字符串，兼容小红书小工具要求的 Chrome 61 基线（对网页版无副作用）：
- inset:0 → top/right/bottom/left
- env(safe-area-inset-X[, …]) → var(--safe-area-inset-X)（index.html 里给出默认值，模拟器注入的同名变量优先）
- width:min(a,b) 之类：前面补一条只用第二个参数的回退声明
"""
import re, sys, pathlib
root = pathlib.Path(sys.argv[1])
files = [p for p in (root / 'src').rglob('*.ts')]
INSET = re.compile(r'(?<![-\w])inset:0(?=[;}\s`\'"])')
ENV = re.compile(r'env\(safe-area-inset-(top|bottom|left|right)(?:,\s*0px)?\)')
MINW = re.compile(r'(?<![-\w])((?:max-)?width):min\(([^,()]+),([^()]+)\)')
n = {'inset': 0, 'env': 0, 'min': 0}
for p in files:
    s = p.read_text()
    t, a = INSET.subn('top:0;right:0;bottom:0;left:0', s)
    t, b = ENV.subn(lambda m: f'var(--safe-area-inset-{m[1]})', t)
    t, c = MINW.subn(lambda m: f'{m[1]}:{m[3]};{m[1]}:min({m[2]},{m[3]})', t)
    if t != s:
        p.write_text(t)
        n['inset'] += a; n['env'] += b; n['min'] += c
print(n)
