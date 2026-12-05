"""Use ordinary keyboard input on one verified Chrome folder chooser in this ephemeral Xvfb job."""
import ctypes,ctypes.util,os,re,subprocess,sys,time
folder=os.path.realpath(sys.argv[1]);pid=int(sys.argv[2])
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.getuid()!=0 and os.environ.get("DISPLAY","").startswith(":")
assert re.fullmatch(r"/tmp/arcify-installed-startup-[A-Za-z0-9]+/extension",folder) and os.path.isfile(folder+"/manifest.json")
x=ctypes.CDLL(ctypes.util.find_library("X11"));xt=ctypes.CDLL(ctypes.util.find_library("Xtst"))
ptr=ctypes.c_void_p;ul=ctypes.c_ulong;ui=ctypes.c_uint;ci=ctypes.c_int; P=ctypes.POINTER
x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=ptr
d=x.XOpenDisplay(None);assert d
x.XDefaultRootWindow.argtypes=[ptr]; x.XDefaultRootWindow.restype=ul; root=x.XDefaultRootWindow(d)
x.XFree.argtypes=[ptr];x.XQueryTree.argtypes=[ptr,ul,P(ul),P(ul),P(P(ul)),P(ui)]
x.XInternAtom.argtypes=[ptr,ctypes.c_char_p,ci];x.XInternAtom.restype=ul
x.XGetWindowProperty.argtypes=[ptr,ul,ul,ctypes.c_long,ctypes.c_long,ci,ul,P(ul),P(ci),P(ul),P(ul),P(ptr)]
x.XGetTransientForHint.argtypes=[ptr,ul,P(ul)]
class Attributes(ctypes.Structure):
    _fields_=[(k,ci) for k in ("x","y","width","height","border_width","depth")]+[("visual",ptr),("root",ul)]+[(k,ci) for k in ("window_class","bit_gravity","win_gravity","backing_store")]+[("backing_planes",ul),("backing_pixel",ul),("save_under",ci),("colormap",ul),("map_installed",ci),("map_state",ci),("all_event_masks",ctypes.c_long),("your_event_mask",ctypes.c_long),("do_not_propagate_mask",ctypes.c_long),("override_redirect",ci),("screen",ptr)]
x.XGetWindowAttributes.argtypes=[ptr,ul,P(Attributes)]
def children(w):
    c=P(ul)();n=ui();rt=ul();parent=ul()
    if not x.XQueryTree(d,w,ctypes.byref(rt),ctypes.byref(parent),ctypes.byref(c),ctypes.byref(n)):return []
    result=[c[i] for i in range(n.value)]
    if c:x.XFree(c)
    return result
def prop(w,key):
    atom=x.XInternAtom(d,key.encode(),1);kind=ul();fmt=ci();size=ul();left=ul();data=ptr()
    if not atom:return None
    status=x.XGetWindowProperty(d,w,atom,0,256,0,0,ctypes.byref(kind),ctypes.byref(fmt),ctypes.byref(size),ctypes.byref(left),ctypes.byref(data))
    if status or not data:return None
    try:
        if fmt.value==8:return ctypes.string_at(data,size.value).decode(errors="replace")
        if fmt.value==32 and size.value:return ctypes.cast(data,P(ul))[0]
    finally:x.XFree(data)
def chooser():
    hits=[];seen=[];tops=children(root)
    for w in tops+[sub for top in tops for sub in children(top)]:
        title=prop(w,"_NET_WM_NAME") or prop(w,"WM_NAME") or ""
        if not isinstance(title,str) or not title:continue
        pp=prop(w,"_NET_WM_PID");cls=prop(w,"WM_CLASS") or "";parent=ul();transient=x.XGetTransientForHint(d,w,ctypes.byref(parent));at=Attributes();mapped=x.XGetWindowAttributes(d,w,ctypes.byref(at)) and at.map_state==2
        seen.append((title,pp,cls,str(parent.value),bool(mapped)))
        if title.strip().rstrip(".:").lower() not in ("select the extension directory","select an extension directory","select a folder","select folder","open folder","choose a folder","select directory"):continue
        if pp!=pid or not isinstance(cls,str) or "chrome" not in cls.lower() or not transient or not parent.value or not mapped:continue
        hits.append((w,title))
    return hits,seen
end=time.monotonic()+12
while True:
    hits,seen=chooser()
    if len(hits)==1:break
    assert not hits and time.monotonic()<end,("Expected one visible Chrome-owned folder chooser",seen)
    time.sleep(.1)
wid,title=hits[0]
x.XSetInputFocus.argtypes=[ptr,ul,ci,ul];x.XSync.argtypes=[ptr,ci]
x.XStringToKeysym.argtypes=[ctypes.c_char_p];x.XStringToKeysym.restype=ul
x.XKeysymToKeycode.argtypes=[ptr,ul];x.XKeysymToKeycode.restype=ui
x.XGetInputFocus.argtypes=[ptr,ctypes.POINTER(ul),ctypes.POINTER(ci)]
xt.XTestFakeKeyEvent.argtypes=[ptr,ui,ci,ul];xt.XTestFakeKeyEvent.restype=ci
def key(n,pressed):
    keycode=x.XKeysymToKeycode(d,x.XStringToKeysym(n.encode()));assert keycode and xt.XTestFakeKeyEvent(d,keycode,int(pressed),0)
def stroke(n):key(n,1);key(n,0)
def focus():
    assert chooser()[0]==[(wid,title)]
    x.XSetInputFocus(d,wid,2,0);x.XSync(d,0)
    v,mode=ul(),ci();x.XGetInputFocus(d,ctypes.byref(v),ctypes.byref(mode));assert v.value==wid
focus();key("Control_L",1);stroke("l");key("Control_L",0);x.XSync(d,0);time.sleep(.25)
focus()
for c in folder:
    if c.isupper():key("Shift_L",1)
    stroke({"/":"slash","-":"minus"}.get(c,c.lower()))
    if c.isupper():key("Shift_L",0)
x.XSync(d,0);time.sleep(.8);focus();stroke("Return");x.XSync(d,0);time.sleep(1)
if chooser()[0]==[(wid,title)]:
    # Verified from this identical ephemeral GTK chooser's actual screenshot: Open, lower right.
    # Enter on a directory navigates; click the visible Open button to select the current directory.
    at=Attributes();assert x.XGetWindowAttributes(d,wid,ctypes.byref(at)) and (at.width,at.height)==(1124,822)
    x.XTranslateCoordinates.argtypes=[ptr,ul,ul,ci,ci,P(ci),P(ci),P(ul)]
    xx,yy,child=ci(),ci(),ul()
    assert x.XTranslateCoordinates(d,wid,root,1075,799,ctypes.byref(xx),ctypes.byref(yy),ctypes.byref(child))
    xt.XTestFakeMotionEvent.argtypes=[ptr,ci,ci,ci,ul];xt.XTestFakeButtonEvent.argtypes=[ptr,ui,ci,ul]
    focus();assert xt.XTestFakeMotionEvent(d,0,xx.value,yy.value,0);x.XSync(d,0)
    assert chooser()[0]==[(wid,title)]
    assert xt.XTestFakeButtonEvent(d,1,1,0) and xt.XTestFakeButtonEvent(d,1,0,0);x.XSync(d,0);time.sleep(.8)
if chooser()[0]==[(wid,title)]:
    # Only this verified synthetic chooser; capture its actual state rather than send more guessed input.
    import struct,zlib,base64
    at=Attributes();assert x.XGetWindowAttributes(d,wid,ctypes.byref(at));assert 40<at.width<3000 and 40<at.height<2200
    x.XGetImage.argtypes=[ptr,ul,ci,ci,ui,ui,ul,ci];x.XGetImage.restype=ptr
    im=x.XGetImage(d,wid,0,0,at.width,at.height,ul(-1).value,2);assert im
    x.XGetPixel.argtypes=[ptr,ci,ci];x.XGetPixel.restype=ul
    def chunk(t,v):return struct.pack(">I",len(v))+t+v+struct.pack(">I",zlib.crc32(t+v)&0xffffffff)
    b=bytearray()
    for yy in range(at.height):
        b.append(0)
        for xx in range(at.width):
            rgb=x.XGetPixel(im,xx,yy);b.extend(((rgb>>16)&255,(rgb>>8)&255,rgb&255))
    png=b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",at.width,at.height,8,2,0,0,0))+chunk(b"IDAT",zlib.compress(b,6))+chunk(b"IEND",b"")
    assert len(png)<450000
    import pathlib
    # The temp helper writes only its evidence. The parent job will append bytes to the JSON artifact.
    pathlib.Path(os.path.dirname(folder),"verified-synthetic-chooser.png").write_bytes(png)
    print("Observed synthetic chooser geometry:",at.width,at.height,file=sys.stderr)
    import shutil
    # Read only the disposable picker itself; never capture any other window or real user data.
    if shutil.which("import") and shutil.which("tesseract"):
        try:
            png=subprocess.run(["import","-window",str(wid),"png:-"],capture_output=True,check=True,timeout=3).stdout
            words=subprocess.run(["tesseract","stdin","stdout"],input=png,capture_output=True,timeout=3).stdout.decode(errors="replace")
            print("Synthetic native chooser OCR: "+words[:1300],file=sys.stderr)
        except Exception as err:print("Synthetic chooser OCR unavailable: "+str(err),file=sys.stderr)
assert chooser()[0]==[], "Native folder chooser did not accept the current folder; stop here"
print("Confirmed one Chrome-owned folder chooser; selected synthetic extension directory.")
