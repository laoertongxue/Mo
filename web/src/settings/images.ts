import { group, hintEl, rowEl, switchEl, paintSwitch, connectionField } from './controls'
import type { Settings, SettingsPrefs, SettingsPanelHandlers } from './types'

export function createImageSettings(h: SettingsPanelHandlers, prefs: SettingsPrefs) {
  let s3TestSeq = 0
  const s3Field = (label: string, placeholder: string) =>
    connectionField(label, placeholder, () => {
      ++s3TestSeq
      s3Test.textContent = '测试连接'
      s3Result.textContent = '未测试'
      s3Result.className = 'settings-test-result'
      paintS3State()
    })
  // ---- 图像：本地图片 + 图床 ----
  const gImages = group('本地图片')
  const imgFolder = document.createElement('input')
  imgFolder.type = 'text'
  imgFolder.placeholder = './assets'
  imgFolder.className = 'settings-input'
  gImages.appendChild(rowEl('图片保存位置', hintEl('相对文档目录，空 = 默认'), imgFolder))
  const remote = document.createElement('select')
  for (const [value, text] of [['ask','点击后本次加载'], ['never','禁止加载'], ['always','总是加载']] as const)
    remote.add(new Option(text, value))
  remote.onchange = () => {
    prefs.networkImages = remote.value as SettingsPrefs['networkImages']
    h.onPrefsChange(prefs)
  }
  gImages.appendChild(rowEl('外部图片', hintEl('加载外部图片会连接原站。点击完成后生效；切换文稿后重新询问。'), remote))
  const autoUpload = switchEl(
    '粘贴图片时自动上传到图床',
    () => prefs.autoUpload,
    (v) => {
      prefs.autoUpload = v
      h.onPrefsChange(prefs)
    },
  )
  gImages.appendChild(rowEl('粘贴图片时自动上传到图床', hintEl('需先配置下方云端图片'), autoUpload))

  const gS3 = document.createElement('section')
  gS3.className = 'settings-group settings-s3'
  const s3Head = document.createElement('div')
  s3Head.className = 'settings-s3-head'
  const s3Label = document.createElement('p')
  s3Label.className = 'settings-group-label'
  s3Label.textContent = '图床只上传图片'
  const s3Badge = document.createElement('span')
  s3Badge.className = 'settings-badge'
  s3Head.appendChild(s3Label)
  s3Head.appendChild(s3Badge)
  gS3.appendChild(s3Head)
  const s3Lead = document.createElement('p')
  s3Lead.className = 'settings-note'
  s3Lead.textContent = '粘贴图片默认存在文档旁边。图床是写作之外的功能，要自己的预签名地址才上传。'
  gS3.appendChild(s3Lead)
  const s3Details = document.createElement('details')
  s3Details.className = 'settings-details'
  const s3Sum = document.createElement('summary')
  s3Sum.textContent = '使用自己的图床（写作之外）'
  s3Details.appendChild(s3Sum)

  const s3Endpoint = s3Field('预签名服务地址', 'https://api.example.com/presign')
  const s3Bucket = s3Field('存储桶（Bucket）', 'my-bucket')
  const s3Region = s3Field('区域（Region）', 'ap-northeast-1')
  const s3Public = s3Field('公开访问 URL 前缀', 'https://cdn.example.com')
  s3Details.appendChild(s3Endpoint.el)
  const s3Grid = document.createElement('div')
  s3Grid.className = 'settings-field-grid'
  s3Grid.appendChild(s3Bucket.el)
  s3Grid.appendChild(s3Region.el)
  s3Details.appendChild(s3Grid)
  s3Details.appendChild(s3Public.el)

  const s3Note = document.createElement('p')
  s3Note.className = 'settings-note'
  s3Note.textContent = '用于粘贴/插入图片时上传到对象存储。密钥只留在预签名服务，本地不存 AWS 密钥。'
  s3Details.appendChild(s3Note)

  const s3TestRow = document.createElement('div')
  s3TestRow.className = 'settings-test-row'
  const s3Test = document.createElement('button')
  s3Test.type = 'button'
  s3Test.className = 'settings-test'
  s3Test.textContent = '测试连接'
  const s3Result = document.createElement('span')
  s3Result.className = 'settings-test-result'
  s3TestRow.appendChild(s3Test)
  s3TestRow.appendChild(s3Result)
  s3Details.appendChild(s3TestRow)
  gS3.appendChild(s3Details)

  function readS3(): Settings['s3'] {
    return {
      endpoint: s3Endpoint.input.value.trim(),
      bucket: s3Bucket.input.value.trim(),
      region: s3Region.input.value.trim(),
      public_base: s3Public.input.value.trim(),
    }
  }

  function paintS3State(): void {
    const cfg = readS3()
    const configured = !!cfg.endpoint && !!cfg.bucket && !!cfg.region
    s3Badge.textContent = configured ? '已配置' : '未配置'
    s3Badge.classList.toggle('on', configured)
    s3Test.disabled = !configured
    autoUpload.disabled = !configured
    if (!configured) paintSwitch(autoUpload, false)
    else paintSwitch(autoUpload, prefs.autoUpload)
  }

  s3Test.onclick = () => {
    const seq = ++s3TestSeq
    s3Test.disabled = true
    s3Test.textContent = '测试中…'
    s3Result.textContent = '测试中…'
    s3Result.className = 'settings-test-result'
    h.onTestS3(readS3())
      .then((msg) => {
        if (seq !== s3TestSeq) return
        s3Result.textContent = msg
        s3Result.className = 'settings-test-result ok'
      })
      .catch((e) => {
        if (seq !== s3TestSeq) return
        const msg = String(e?.message ?? e).replace(/^Error:\s*/, '')
        s3Result.textContent = msg
        s3Result.className = 'settings-test-result err'
      })
      .finally(() => {
        if (seq !== s3TestSeq) return
        s3Test.disabled = false
        s3Test.textContent = '测试连接'
      })
  }

  function load(s: Partial<Settings>) {
    ++s3TestSeq
    s3Test.textContent = '测试连接'
    remote.value = prefs.networkImages ?? 'ask'
    imgFolder.value = s.image_folder ?? ''
    s3Endpoint.input.value = s.s3?.endpoint ?? ''
    s3Bucket.input.value = s.s3?.bucket ?? ''
    s3Region.input.value = s.s3?.region ?? ''
    s3Public.input.value = s.s3?.public_base ?? ''
    s3Result.textContent = '未测试'
    s3Result.className = 'settings-test-result'
    paintS3State()
  }

  return {
    gImages,
    gS3,
    load,
    readS3,
    get folder() {
      return imgFolder.value.trim()
    },
  }
}
