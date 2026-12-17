from PIL import Image
from pathlib import Path
import os,json
os.chdir(Path(__file__).resolve().parent)
src=Image.open('source/PythonShell.png').convert('RGBA')
def icon(n,mac=False):
 s=round(n*0.81) if mac else n
 im=src.resize((s,s),Image.Resampling.LANCZOS)
 if mac:
  canvas=Image.new('RGBA',(n,n))
  canvas.paste(im,((n-s)//2,)*2)
  return canvas
 return im
def save(im,path,**kwargs):
 Path(path).parent.mkdir(exist_ok=True,parents=True)
 im.save(path,**kwargs)
sizes=[16,20,24,32,40,48,64,96,128,256]
save(icon(256),'build/icon.ico',sizes=[(s,s) for s in sizes])
import struct,io
chunks=b''
for key,n in [('icp4',16),('icp5',32),('icp6',64),('ic07',128),('ic08',256),('ic09',512),('ic10',1024),('ic11',32),('ic12',64),('ic13',256),('ic14',512)]:
 buf=io.BytesIO()
 icon(n,True).save(buf,'PNG')
 data=buf.getvalue()
 chunks+=key.encode()+struct.pack('>I',len(data)+8)+data
Path('build/icon.icns').write_bytes(b'icns'+struct.pack('>I',8+len(chunks))+chunks)
save(icon(1024),'build/icon.png')
entries=[]
for n in [16,32,128,256,512]:
 for scale in (1,2):
  name=f'icon_{n}x{n}'+('@2x' if scale==2 else '')+'.png'
  for d in ['PythonShell.iconset','AppIcon.appiconset']:
   save(icon(n*scale,True),'mac/'+d+'/'+name)
  entries.append(dict(filename=name,idiom='mac',scale=f'{scale}x',size=f'{n}x{n}'))
Path('mac/AppIcon.appiconset/Contents.json').write_text(json.dumps(dict(images=entries,info=dict(author='xcode',version=1)),indent=2))
for name,w,h in [('StoreLogo',50,50),('Square44x44Logo',44,44),('Square150x150Logo',150,150),('Wide310x150Logo',310,150),('LargeTile',310,310),('SmallTile',71,71),('SplashScreen',620,300)]:
 for scale in [100,125,150,200,400]:
  a,b=[int(i*scale/100+.5) for i in (w,h)]
  canvas=Image.new('RGBA',(a,b))
  s=b if h==44 or h==50 else round(b*.8)
  canvas.paste(icon(s),((a-s)//2,(b-s)//2))
  save(canvas,('build/appx/' if scale==100 else 'optional/scaled/')+name+('' if scale==100 else f'.scale-{scale}')+'.png')
for n in [71,150,300,512,720,1024,1080,1200]:
 save(icon(n),f'store/windows/PythonShell-{n}.png')
for n in [16,32,48,64,128,180,192,256,512,1024]:
 save(icon(n),f'web/icon-{n}.png')
save(icon(48),'web/favicon.ico',sizes=[(n,n) for n in [16,32,48]])
for p in Path('.').rglob('*.png'):
 Image.open(p).verify()
for p in Path('.').rglob('*.ico'):
 im=Image.open(p)
 for size in im.ico.sizes(): im.ico.getimage(size).load()
 print(p,im.ico.sizes())
im=Image.open('build/icon.icns')
for size in im.icns.itersizes(): im.icns.getimage(size).load()
print(im.icns.itersizes())
