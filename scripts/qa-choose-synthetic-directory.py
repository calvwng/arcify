"""Use ordinary keyboard input on one verified Chrome folder chooser in this ephemeral Xvfb job."""
import ctypes,ctypes.util,os,re,subprocess,sys,time
folder=os.path.realpath(sys.argv[1]);pid=int(sys.argv[2])
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.getuid()!=0 and os.environ.get("DISPLAY","").startswith(":")
assert re.fullmatch(r"/tmp/arcify-installed-startup-[A-Za-z0-9]+/extension",folder) and os.path.isfile(folder+"/manifest.json")
def output(*args):return subprocess.run(args,check=True,capture_output=True,text=True,timeout=5).stdout
def chooser():
    hits=[]; seen=[]
    for line in output("xwininfo","-root","-tree").splitlines():
        m=re.search(r'^\s*(0x[0-9a-fA-F]+) "([^"]+)"',line)
        if not m:continue
        wid,title=m.groups();seen.append(title)
        if title.strip().rstrip(".:").lower() not in ("select the extension directory","select an extension directory","select a folder","select folder","open folder","choose a folder","select directory"):continue
        attr=output("xprop","-id",wid,"_NET_WM_PID","WM_TRANSIENT_FOR","WM_CLASS")
        if not re.search(r"_NET_WM_PID\(CARDINAL\) = "+str(pid)+r"\b",attr):continue
        if not re.search(r"WM_TRANSIENT_FOR\(WINDOW\).*0x[1-9a-fA-F]",attr):continue
        if "chrome" not in attr.lower():continue
        if "Map State: IsViewable" not in output("xwininfo","-id",wid):continue
        hits.append((int(wid,16),title))
    return hits,seen
end=time.monotonic()+12
while True:
    hits,seen=chooser()
    if len(hits)==1:break
    assert not hits and time.monotonic()<end,("Expected one visible Chrome-owned folder chooser",seen)
    time.sleep(.1)
wid,title=hits[0]
x=ctypes.CDLL(ctypes.util.find_library("X11"));xt=ctypes.CDLL(ctypes.util.find_library("Xtst"))
ptr=ctypes.c_void_p;ul=ctypes.c_ulong;ui=ctypes.c_uint;ci=ctypes.c_int
x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=ptr
d=x.XOpenDisplay(None);assert d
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
x.XSync(d,0);time.sleep(.25);focus();stroke("Return");x.XSync(d,0);time.sleep(.9)
if chooser()[0]==[(wid,title)]:focus();stroke("Return");x.XSync(d,0);time.sleep(.6)
assert chooser()[0]==[], "Native folder chooser is still open; do not send more keys"
print("Confirmed one Chrome-owned folder chooser; selected synthetic extension directory.")
