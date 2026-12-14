from pathlib import Path
import json, subprocess, concurrent.futures, time, os
root=Path(os.environ.get('MUSYNC_TEST_MUSIC','/mnt/datos/Música'))
assert root.is_dir(), f'No existe la carpeta: {root}'
exts={'.mp3','.flac','.wav','.ogg','.oga','.opus','.m4a','.aac','.aiff','.aif','.wma'}
files=sorted(p for p in root.rglob('*') if p.is_file() and p.suffix.lower() in exts)
def verify(p):
    before=p.stat()
    r=subprocess.run(['ffmpeg','-v','error','-i',str(p),'-map','0:a:0','-f','null','-'],capture_output=True,text=True,timeout=120)
    after=p.stat()
    return {'file':str(p.relative_to(root)),'decoded':r.returncode==0,'unchanged':(before.st_size,before.st_mtime_ns)==(after.st_size,after.st_mtime_ns),'error':r.stderr.strip()[:1000]}
start=time.monotonic()
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool: results=list(pool.map(verify,files))
summary={'files':len(files),'decoded':sum(x['decoded'] for x in results),'unchanged':sum(x['unchanged'] for x in results),'seconds':round(time.monotonic()-start,2),'results':results}
Path('docs/library-verification.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2))
print(json.dumps({k:v for k,v in summary.items() if k!='results'}))
print('Errors:',json.dumps([r for r in results if not r['decoded'] or r['error']],ensure_ascii=False))

assert files and all(r['decoded'] and r['unchanged'] for r in results), 'Falló la decodificación o cambió un original'
