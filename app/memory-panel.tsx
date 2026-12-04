"use client";
import { useEffect,useState } from "react";
import type { MemoryItem } from "../lib/memory";
import type { Session } from "../lib/domain";
import { post } from "./request";
export default function MemoryPanel({session}:{session:Session}){
  const [rows,setRows]=useState<MemoryItem[]>([]),[error,setError]=useState(""),[open,setOpen]=useState(false);
  const args={id:session.id,sequence:session.sequence};
  useEffect(()=>{
    if(!open)return;
    let active=true;
    const load=()=>post<MemoryItem[]>({type:"memories",...args}).then(r=>active && setRows(r)).catch(e=>active && setError(String(e)));
    void load();const timer=setInterval(load,3000);
    return ()=>{active=false;clearInterval(timer)};
  },[open,args.id,args.sequence]);
  async function submit(data:object){
    try{setError("");setRows(await post<MemoryItem[]>({...args,...data}))}catch(e){setError(String(e))}
  }
  return <details className="memory-panel" onToggle={e=>setOpen(e.currentTarget.open)}><summary>她记得 · 管理记忆</summary>
    {rows.map(m=><form key={m.id+":"+m.text+":"+m.enabled} onSubmit={e=>{
      e.preventDefault();const data=new FormData(e.currentTarget);void submit({type:"editMemory",memoryId:m.id,text:data.get("text"),enabled:data.has("enabled")});
    }}><b>{m.kind}</b><textarea name="text" defaultValue={m.text} required/><label><input type="checkbox" name="enabled" defaultChecked={!!m.enabled}/> 使用</label><button>保存</button>
    <small>来源 {m.sources.map(id=>session.messages.find(v=>v.id===id)?.content??("消息 #"+id)).join("、")}</small></form>)}
    {!rows.length && <p>还没有钉住的消息或提取的事实。</p>}
    <label>记住这句<select defaultValue="" onChange={e=>{if(e.target.value)void submit({type:"pin",message:Number(e.target.value)});e.target.value=""}}><option value="">选择一条消息</option>{session.messages.filter(m=>m.role!=="event").map(m=><option key={m.id} value={m.id}>{m.content.slice(0,50)}</option>)}</select></label>
    {error && <p role="alert">{error}</p>}
  </details>
}
