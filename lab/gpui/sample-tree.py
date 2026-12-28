import gzip,re,sys,collections
IDLE=re.compile(r'__psynch_cvwait|__workq_kernreturn|semaphore_wait|semaphore_timedwait|mach_msg2_trap|kevent|__select|__ulock_wait|__semwait')
f=sys.argv[1]
t=(gzip.open(f,'rt') if f.endswith('gz') else open(f)).read()
cg=t.split('Call graph:')[1].split('Total number in stack')[0].split('\n')
threads=[];cur=None
for l in cg:
    m=re.match(r'^    (\d+) (Thread.*)',l)
    if m: cur=[m.group(2),int(m.group(1)),[]];threads.append(cur);continue
    m=re.match(r'^    ([ +!:|]*)(\d+) (.*)$',l)
    if m and cur: cur[2].append((len(m.group(1)),int(m.group(2)),m.group(3)))
for name,total,rows in threads:
    # self counts
    self_=collections.Counter();incl=collections.Counter();stack=[]
    busy=0
    n=len(rows)
    childsum=[0]*n;st=[]
    for i,(d,c,s) in enumerate(rows):
        while st and rows[st[-1]][0]>=d: st.pop()
        if st: childsum[st[-1]]+=c
        st.append(i)
    st=[]
    for i,(d,c,s) in enumerate(rows):
        while st and rows[st[-1]][0]>=d: st.pop()
        st.append(i)
        own=c-childsum[i]
        if own>0 and not IDLE.search(s):
            busy+=own
            seen=set()
            for k in st:
                fn=re.sub(r'  \(in (.+?)\).*',r' [\1]',rows[k][2])
                fn=re.sub(r'\[react-native-gpui-paseo-gpui\]','',fn)[:150]
                if fn not in seen: seen.add(fn); incl[fn]+=own
            self_[re.sub(r'  \(in (.+?)\).*',r' [\1]',s)[:120]]+=own
    if busy>40:
        print(f'## {name[:70]} busy {busy}/{total} = {100*busy/total:.0f}%')
        if len(sys.argv)>2:
            for fn,c in incl.most_common(int(sys.argv[2])): print('   ',c,fn)
            print('    -- self'); 
            for fn,c in self_.most_common(8): print('   ',c,fn)
