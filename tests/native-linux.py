import json,urllib.request,urllib.error,urllib.parse,time,sqlite3,os
from pathlib import Path
# Launch the packaged app with an isolated XDG_DATA_HOME before running this test.
base='http://127.0.0.1:4040/api'
results=[]
def request(path,method='GET',headers=None):
 r=urllib.request.urlopen(urllib.request.Request(base+path,method=method,headers=headers or {}),timeout=15)
 return r.status,dict(r.headers),r.read()
def status():return json.loads(request('/status')[2])['player']
def wait_for(predicate,timeout=20):
 end=time.time()+timeout
 while time.time()<end:
  s=status()
  if predicate(s):return s
  time.sleep(.3)
 raise AssertionError(s)
def ok(name,value):results.append({'test':name,'result':value});print(name,json.dumps(value,ensure_ascii=False))
def must_error(path,code,headers=None,method='GET'):
 try:request(path,method,headers);raise AssertionError('accepted forbidden request')
 except urllib.error.HTTPError as e:assert e.code==code,(e.code,code)
test_data=Path(os.environ.get('MUSYNC_TEST_DATA_DIR','/tmp/musync-native-qa/data/com.musync.desktop'))
assert (test_data/'musync.db').is_file(), 'Falta preparar la base aislada'
db=sqlite3.connect(f'file:{test_data / "musync.db"}?mode=ro',uri=True);track=db.execute('select path,title,duration from tracks where duration>60 order by id desc limit 1').fetchone();path,title,duration=track
encoded=urllib.parse.quote(path,safe='')
code,headers,body=request('/stream?path='+encoded,headers={'Range':'bytes=0-127'})
assert code==206 and len(body)==128
assert body==Path(path).read_bytes()[:128];ok('rango_HTTP_206_igual_a_archivo',True)
must_error('/stream?path='+urllib.parse.quote('/etc/passwd',safe=''),404);ok('archivo_ajeno_bloqueado',True)
must_error('/status',403,{'Origin':'https://untrusted.example'});ok('origen_web_ajeno_bloqueado',True)
must_error('/player/volume?value=NaN',400,method='POST');ok('volumen_invalido_rechazado',True)
request('/player/volume?value=0','POST')
request('/player/search-and-play?query='+urllib.parse.quote(title,safe=''),'POST')
s=wait_for(lambda s:s['playing'] and s['position']>0.3);ok('reproduccion_real_MP3',s)
request('/player/pause','POST');s=wait_for(lambda s:not s['playing']);paused=s['position'];time.sleep(1);assert abs(status()['position']-paused)<.5;ok('pausa_sin_avance',True)
request('/player/play','POST');s=wait_for(lambda s:s['playing']);ok('reanudar',True)
request('/player/seek?seconds=25','POST');s=wait_for(lambda s:s['position']>=25);ok('seek_real',s['position'])
old=s['track_id'];request('/player/next','POST');s=wait_for(lambda s:s['playing'] and s['track_id']!=old);ok('siguiente_real',s)
request('/player/seek?seconds='+str(max(0,s['duration']-1)),'POST');old=s['track_id'];s=wait_for(lambda s:s['playing'] and s['track_id']!=old,30);ok('avance_automatico_real',s)
request('/player/pause','POST')
Path('docs/native-linux-verification.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))
