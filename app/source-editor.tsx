"use client";
import { useEffect, useState } from "react";
import type { Revision } from "../lib/domain";
import { post } from "./request";

type Detail = {original:string; chunks:{ordinal:number; heading:string; text:string}[]};
export default function SourceEditor({rev,id,editable,saved}:{rev:Revision;id:string;editable:boolean;saved:(r:Revision)=>Promise<void>}) {
  const ref = rev.work.sources.find(s => s.id === id);
  const [title,setTitle] = useState(ref?.title ?? "");
  const [text,setText] = useState("");
  const [roles,setRoles] = useState(ref?.visibleTo ?? []);
  const [detail,setDetail] = useState<Detail>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (ref) post<Detail>({type:"source",id:rev.id,sourceId:id}).then(d => {
      if(active){ setText(d.original); setDetail(d); }
    }).catch(e => active && setError(e.message));
    return () => {active=false};
  },[id,ref,rev.id]);
  return <form className="details" onSubmit={async e=>{
    e.preventDefault(); setBusy(true); setError("");
    try { await saved(await post<Revision>({type:"saveSource",id:rev.id,sourceId:ref?.id,title,text,visibleTo:roles.length?roles:undefined})); }
    catch(e){setError(String(e))} finally{setBusy(false)}
  }}>
    <fieldset disabled={!editable || busy || (!!ref && !detail)}>
      <label>资料名称<input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <label>读取文本文件<input type="file" accept=".txt,.md" onChange={async e=>{
        const file=e.target.files?.[0]; if(!file)return;
        try {const value=await file.text(); if(value.length>200000)throw new Error("单份资料最多 20 万字");
        setText(value); if(!title)setTitle(file.name.replace(/\.(txt|md)$/i,""));}catch(e){setError(String(e))}
      }}/></label>
      <label>原文<textarea required maxLength={200000} value={text} onChange={e=>setText(e.target.value)}/></label>
      <label>哪些角色知道（留空为全员）<select multiple value={roles} onChange={e=>setRoles(Array.from(e.target.selectedOptions,o=>o.value))}>
        {rev.work.characters.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      {editable && <button className="primary">保存为新版本</button>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {detail && <details><summary>检索片段 · {detail.chunks.length}</summary>{detail.chunks.map(c=><p key={c.ordinal}><b>{c.heading}</b> {c.text}</p>)}</details>}
  </form>
}
