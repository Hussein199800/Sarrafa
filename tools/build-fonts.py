"""يعيد توليد vendor/fonts (الخط وأيقونات Tabler المستخدمة في الموقع فقط).
شغّله بعد استخدام أيقونة جديدة:
  pip install fonttools brotli
  npm pack @tabler/icons-webfont@3.31.0 @fontsource-variable/readex-pro@5.3.1   (في مجلد مؤقت، ثم فك كل ملف في مجلد)
  python3 tools/build-fonts.py <مجلد tabler/package> <مجلد readex/package>
"""
import re, subprocess, shutil, os, sys
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))+'/'
T,P=[a.rstrip('/')+'/' for a in sys.argv[1:3]]; out=ROOT+'vendor/fonts/'; os.makedirs(out,exist_ok=True)
css=open(T+'dist/tabler-icons.css').read()
M=dict(re.findall(r'\.ti-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)"',css))
src=''.join(open(ROOT+f).read() for f in ['script.js','index.html','style.css'])
used=set(re.findall(r'ti-([a-z0-9-]+[a-z0-9])',src))
js=open(ROOT+'script.js').read()
used|={w for w in re.findall(r'"([a-z0-9-]+)"',js) if w in M}
miss=sorted(u for u in used if u not in M); print('not icons:',miss)
used={u for u in used if u in M}|{'chevron-down'}
assert M['chevron-down']=='ea5f'
cp=','.join('U+'+M[u] for u in sorted(used))
subprocess.check_call(['pyftsubset',T+'dist/fonts/tabler-icons.ttf','--unicodes='+cp,'--flavor=woff2','--output-file='+out+'tabler.woff2'])
o='/* مولّد: Readex Pro (OFL) وأيقونات Tabler (MIT) المستخدمة فقط.\n   لإضافة أيقونة: شغّل tools/build-fonts.py. */\n'
R={'ar':'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC','la':'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD','lx':'U+0100-02BA,U+20A0-20AB,U+20AD-20C0,U+2113'}
for k,n in (('ar','arabic'),('la','latin'),('lx','latin-ext')):
  shutil.copy(P+f'files/readex-pro-{n}-wght-normal.woff2',out+f'readex-{k}.woff2')
  o+=f'@font-face {{ font-family: "Readex Pro"; font-weight: 160 700; font-display: swap; src: url("readex-{k}.woff2") format("woff2"); unicode-range: {R[k]}; }}\n'
o+='@font-face { font-family: "tabler-icons"; font-weight: 400; src: url("tabler.woff2") format("woff2"); }\n.ti { font-family: "tabler-icons" !important; font-style: normal; font-weight: normal !important; font-variant: normal; text-transform: none; line-height: 1; -webkit-font-smoothing: antialiased; }\n'
for u in sorted(used): o+=f'.ti-{u}::before {{ content: "\\{M[u]}"; }}\n'
open(out+'fonts.css','w').write(o)
shutil.copy(P+'LICENSE',out+'LICENSE-Readex-Pro.txt'); shutil.copy(T+'LICENSE',out+'LICENSE-Tabler.txt')
for f in os.listdir(out): os.chmod(out+f,0o644)
print(len(used))
