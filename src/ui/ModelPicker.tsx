// 用的时候才选模型：搜索已连接接口的全部模型，默认是上一次用的那个
import { useMemo } from 'react'
import { hostOf, refreshModels } from '../lib/llm.ts'
import { getModels, modelKeys, modelName, useModel } from '../lib/store.ts'
import { Combobox, openManage, useLive, type Option } from './kit.tsx'

export function ModelPicker({ inline }: { inline?: boolean }) {
  const m = useLive(getModels, [])
  const options = useMemo(() => {
    if (!m) return []
    const host = new Map(m.providers.map((p) => [p.id, hostOf(p.baseUrl)]))
    // 做向量、排序、语音的模型不会回答问题，放到最后
    const deaf = (k: string) => /embed|bge|rerank|whisper|asr|tts|speech|transcri|moderation|dall-e|stable-diffusion|flux/i.test(modelName(k))
    return modelKeys(m).sort((a, b) => +deaf(a) - +deaf(b)).map((k): Option => ({ id: k, label: modelName(k), hint: m.providers.length > 1 ? host.get(k.slice(0, k.indexOf('|'))) : undefined }))
  }, [m])
  if (!m) return null
  if (!m.providers.length) return <button type="button" className="link" onClick={() => openManage('model')}>去连接一个模型接口</button>
  return (
    <Combobox label="模型" value={m.active} options={options} inline={inline} placeholder="选择模型" search="搜索模型" empty="没有找到"
      onOpen={() => void refreshModels()} onChange={(k) => void useModel(k)}
      custom={(q) => m.providers.map((p) => ({ id: `${p.id}|${q}`, label: q, hint: `直接使用，${hostOf(p.baseUrl)}` }))} />
  )
}
