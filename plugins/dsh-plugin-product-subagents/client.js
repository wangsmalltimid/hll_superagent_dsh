window.__ModuleLoader__.load({
  id: 'dsh-plugin-product-subagents',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'productSubagents'
    const PANEL = 'product-subagents'
    const COPY = {
      zh: {
        panel: 'Agent 状态', title: 'Product agents', subtitle: '查看支持的外部 Agent、可用性与当前运行情况。',
        refresh: '刷新状态', refreshing: '刷新中…', loading: '正在获取 Agent 状态…', offline: '无法获取状态', stale: '以下是上次成功获取的数据，当前连接已中断。',
        all: '全部', ready: '正常', running: '运行中', error: '异常', missing: '未安装 / 不可用', warning: '待检查', completed: '已完成', cancelled: '已取消', idle: '空闲', unknown: '未知',
        supported: '支持的 Agent', available: '已注册', issues: '需要关注', search: '搜索 Agent 名称或命令', noMatch: '没有符合条件的 Agent。', noProviders: '暂无已配置的 Agent。',
        auth: '登录检查', command: '启动命令', reason: '检测信息', registered: '已注册，可接收委派', unregistered: '未注册，无法接收委派',
        hint: '可用性在插件启动时检测；登录文件存在不代表凭据有效。安装 CLI 或更改配置后请重启 DSH。',
        children: '子 Agent 会话', noChildren: '暂无保持连接的子 Agent 会话。', model: '模型', inherit: '跟随产品默认',
        runs: '最近运行', noRuns: '暂无运行记录。通过 product_delegate 委派任务后，运行状态会显示在这里。', history: '记录仅包含本次插件启动后的运行，重启后清空。',
        'reason.ready': '启动命令可用。', 'reason.running': '当前有任务正在运行。', 'reason.error': '最近一次任务失败，请查看对应会话或 CLI 日志。', 'reason.missing': '未在 PATH 中找到可用启动命令。', 'reason.warning': '启动命令可用，登录状态需要检查。',
        authPresent: '已发现登录文件；凭据有效性在实际调用时验证。', authMissing: '未发现登录文件，请先登录对应的 Agent CLI。', authNone: '此 Agent 未配置登录文件检查。', submissionFailed: '任务执行失败。请查看对应会话或 CLI 日志以获取具体原因。', statusFilter: '按 Agent 状态筛选',
        updated: '最近更新', auto: '每 3 秒自动更新', connectionError: '连接错误，请稍后重试。', count: '个', started: '开始时间', details: '查看检测详情', active: '当前运行',
      },
      en: {
        panel: 'Agent status', title: 'Product agents', subtitle: 'Supported external agents, availability and live activity.',
        refresh: 'Refresh status', refreshing: 'Refreshing…', loading: 'Loading agent status…', offline: 'Unable to load status', stale: 'Showing the last successful snapshot. The connection is currently unavailable.',
        all: 'All', ready: 'Ready', running: 'Running', error: 'Error', missing: 'Unavailable', warning: 'Needs checking', completed: 'Completed', cancelled: 'Cancelled', idle: 'Idle', unknown: 'Unknown',
        supported: 'Supported agents', available: 'Registered', issues: 'Needs attention', search: 'Search by agent or command', noMatch: 'No agents match these filters.', noProviders: 'No agents configured.',
        auth: 'Login check', command: 'Command', reason: 'Detection details', registered: 'Registered for delegation', unregistered: 'Not registered for delegation',
        hint: 'Availability is checked at plugin startup. Login files do not guarantee valid credentials. Restart DSH after installing a CLI or changing configuration.',
        children: 'Child agent sessions', noChildren: 'No connected child agent sessions.', model: 'Model', inherit: 'Product default',
        runs: 'Recent runs', noRuns: 'No runs yet. Delegate a task with product_delegate to see activity here.', history: 'Runs are kept only for the current plugin lifetime and cleared on restart.',
        'reason.ready': 'Command available.', 'reason.running': 'Product submissions are running.', 'reason.error': 'The latest submission failed. Check the session or CLI logs.', 'reason.missing': 'No working command found on PATH.', 'reason.warning': 'Command available; login may be required.',
        authPresent: 'Login files found; credentials are validated at call time.', authMissing: 'No login files found. Log in to the agent CLI first.', authNone: 'No login-file check configured for this agent.', submissionFailed: 'Product submission failed. Check the session or CLI logs for details.', statusFilter: 'Filter by agent status',
        updated: 'Updated', auto: 'Updates every 3 seconds', connectionError: 'Connection error. Please retry.', count: '', started: 'Started', details: 'Detection details', active: 'Active runs',
      },
    }
    const CSS = `
.psa-page{box-sizing:border-box;container-type:inline-size;width:100%;height:100%;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6}
.psa-page *{box-sizing:border-box}.psa-content{max-width:1120px;margin-inline:auto;padding:32px 24px 48px;min-width:0}.psa-header,.psa-toolbar,.psa-heading,.psa-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.psa-header{align-items:flex-start;margin-block-end:24px}.psa-page h1{font-size:24px;line-height:1.35;margin:0 0 8px;font-weight:600}.psa-page h2{font-size:17px;line-height:1.4;margin:0;font-weight:600}.psa-page h3{font-size:15px;margin:0;font-weight:600;overflow-wrap:anywhere}.psa-muted{color:var(--dsw-alias-label-secondary);margin:0;overflow-wrap:anywhere}.psa-fine{font-size:12px}.psa-button,.psa-select,.psa-search{font:inherit;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);min-height:40px;padding:8px 12px;max-width:100%}.psa-button{cursor:pointer;flex:none}.psa-button:hover{background:var(--dsw-alias-interactive-bg-hover)}.psa-button:disabled{cursor:wait;opacity:.65}.psa-page :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}.psa-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-block-end:28px}.psa-metric{background:var(--dsw-alias-bg-module-platform);border-radius:10px;padding:16px;min-width:0;overflow-wrap:anywhere}.psa-number{font-size:26px;line-height:1.3;font-weight:600;font-variant-numeric:tabular-nums}.psa-toolbar{margin-block:16px}.psa-search{flex:1;min-width:0}.psa-select{flex:0 1 auto}.psa-agents{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.psa-agent{min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:18px}.psa-agent .psa-heading{align-items:flex-start;flex-wrap:nowrap}.psa-agent .psa-heading h3{min-width:0;flex:1}.psa-badge{display:inline-flex;align-items:center;gap:6px;max-width:100%;font-size:12px;padding:3px 8px;border-radius:6px;background:var(--dsw-alias-bg-module-platform);overflow-wrap:anywhere}.psa-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}.psa-ready,.psa-completed{color:var(--dsw-alias-state-success-primary)}.psa-running{color:var(--dsw-alias-state-business-primary)}.psa-error{color:var(--dsw-alias-state-error-primary)}.psa-warning,.psa-missing{color:var(--dsw-alias-state-warn-label)}.psa-idle,.psa-cancelled,.psa-unknown{color:var(--dsw-alias-label-secondary)}.psa-command{display:block;margin-block:12px 8px;font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap}.psa-page details{margin-block-start:12px}.psa-page summary{cursor:pointer;color:var(--dsw-alias-label-secondary);width:fit-content;max-width:100%;border-radius:4px}.psa-page dl{margin:12px 0 0}.psa-page dt{font-size:12px;color:var(--dsw-alias-label-secondary);margin-block-start:8px}.psa-page dd{margin:2px 0 0;overflow-wrap:anywhere}.psa-section{margin-block-start:32px}.psa-section .psa-heading{margin-block-end:12px}.psa-empty{padding:24px 16px;text-align:center;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.psa-note{margin-block:14px 0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.psa-list{display:flex;flex-direction:column;gap:8px}.psa-item{padding:14px 16px;background:var(--dsw-alias-bg-module-platform);border-radius:8px;min-width:0}.psa-item .psa-row>div{min-width:0;flex:1;overflow-wrap:anywhere}.psa-id{font-size:12px;overflow-wrap:anywhere;margin-block:4px 0}.psa-alert{border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;padding:14px 16px;margin-block-end:20px;overflow-wrap:anywhere}.psa-error-text{color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere;margin-block:8px 0}.psa-footer{display:flex;gap:8px 16px;flex-wrap:wrap;margin-block-start:24px;color:var(--dsw-alias-label-secondary);font-size:12px}
@container(max-width:600px){.psa-content{padding:24px 16px 32px}.psa-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.psa-agents{grid-template-columns:minmax(0,1fr)}.psa-toolbar{align-items:stretch}.psa-search{flex-basis:100%}.psa-button,.psa-select{min-height:44px}.psa-header .psa-button{width:100%}}
`
    function Icon() {
      return h('svg', { width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true },
        h('rect',{x:3,y:3,width:7,height:7,rx:2}),h('rect',{x:14,y:3,width:7,height:7,rx:2}),h('rect',{x:3,y:14,width:7,height:7,rx:2}),h('path',{d:'M14 18h2l2-4 2 7 2-3'}))
    }
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, COPY))
      const t = ctx.locale.bind(NS)
      function Badge({ status }) {
        const known = ['ready','running','error','missing','warning','completed','cancelled','idle']
        const key = known.includes(status) ? status : 'unknown'
        return h('span',{className:`psa-badge psa-${key}`},h('span',{className:'psa-dot','aria-hidden':true}),t(key))
      }
      function Page() {
        const [data,setData] = React.useState(null)
        const [error,setError] = React.useState('')
        const [busy,setBusy] = React.useState(false)
        const [query,setQuery] = React.useState('')
        const [filter,setFilter] = React.useState('all')
        const refreshRef = React.useRef(null)
        React.useEffect(() => {
          let live=true, timer, controller, pending=false
          async function refresh(manual=false) {
            if(pending || !live) return
            pending=true; if(manual)setBusy(true)
            controller = new AbortController()
            const timeout = setTimeout(() => controller.abort(),10000)
            try {
              const response=await fetch('/product-subagents/api/status',{signal:controller.signal,credentials:'same-origin',cache:'no-store'})
              if(!response.ok) throw new Error(`HTTP ${response.status}`)
              const value=await response.json()
              if(!Array.isArray(value.providers)||!Array.isArray(value.children)||!Array.isArray(value.runs)) throw new Error('Invalid status response')
              if(live){setData(value);setError('')}
            } catch(e) { if(live) setError(e.name==='AbortError' ? t('connectionError') : e.message) }
            finally { clearTimeout(timeout);pending=false;if(live)setBusy(false) }
          }
          refreshRef.current=refresh
          refresh()
          timer=setInterval(()=>{if(!document.hidden)refresh()},3000)
          const onVisible=()=>{if(!document.hidden)refresh()}
          document.addEventListener('visibilitychange',onVisible)
          return ()=>{live=false;clearInterval(timer);controller?.abort();document.removeEventListener('visibilitychange',onVisible);refreshRef.current=null}
        },[])
        const providers=data?.providers||[]
        const shown=providers.filter(p=> (filter==='all'||p.status===filter) && `${p.label} ${p.id} ${p.command}`.toLowerCase().includes(query.toLowerCase().trim()))
        const date=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?'—':d.toLocaleString()}
        const metric=(label,value)=>h('div',{className:'psa-metric',key:label},h('div',{className:'psa-number'},value),h('div',{className:'psa-muted'},t(label)))
        return h('div',{className:'psa-page'},h('style',null,CSS),h('main',{className:'psa-content'},
          h('header',{className:'psa-header'},h('div',null,h('h1',null,t('title')),h('p',{className:'psa-muted'},t('subtitle'))),h('button',{className:'psa-button',type:'button',disabled:busy,onClick:()=>refreshRef.current?.(true)},t(busy?'refreshing':'refresh'))),
          error&&h('div',{className:'psa-alert',role:'alert'},h('strong',null,t('offline')),h('div',null,error),data&&h('p',{className:'psa-muted'},t('stale'))),
          !data&&!error&&h('p',{role:'status'},t('loading')),
          data&&h(React.Fragment,null,
            h('div',{className:'psa-metrics'},metric('supported',providers.length),metric('available',providers.filter(p=>p.registered).length),metric('active',providers.reduce((n,p)=>n+(p.running||0),0)),metric('issues',providers.filter(p=>['error','missing','warning'].includes(p.status)).length)),
            h('section',{'aria-label':t('supported')},h('h2',null,t('supported')),
              h('div',{className:'psa-toolbar'},h('input',{className:'psa-search',type:'search',value:query,onChange:e=>setQuery(e.target.value),placeholder:t('search'),'aria-label':t('search')}),h('select',{className:'psa-select',value:filter,onChange:e=>setFilter(e.target.value),'aria-label':t('statusFilter')},['all','ready','running','error','warning','missing'].map(s=>h('option',{key:s,value:s},t(s))))),
              h('div',{className:'psa-agents'},shown.map(p=>h('article',{className:'psa-agent',key:p.id},
                h('div',{className:'psa-heading'},h('h3',null,p.label||p.id),h(Badge,{status:p.status})),
                h('code',{className:'psa-command'},p.command),h('p',{className:'psa-muted psa-fine'},t(p.registered?'registered':'unregistered')),
                h('details',null,h('summary',null,t('details')),h('dl',null,h('dt',null,t('reason')),h('dd',null,t(`reason.${p.status}`)),h('dt',null,t('auth')),h('dd',null,t(p.auth?.note==='no auth required'?'authNone':p.auth?.ok?'authPresent':'authMissing'))))))),
              !shown.length&&h('p',{className:'psa-empty'},t(providers.length?'noMatch':'noProviders')),h('p',{className:'psa-note'},t('hint'))),
            h('section',{className:'psa-section','aria-label':t('children')},h('div',{className:'psa-heading'},h('h2',null,t('children')),h('span',{className:'psa-muted'},data.children.length)),
              h('div',{className:'psa-list'},data.children.map(c=>h('article',{className:'psa-item',key:c.id},h('div',{className:'psa-row'},h('div',null,h('strong',null,c.product),h('p',{className:'psa-id'},c.id)),h(Badge,{status:c.status})),h('p',{className:'psa-muted psa-fine'},`${t('model')}: ${c.model&&c.model!=='inherit'?c.model:t('inherit')}`)))),
              !data.children.length&&h('p',{className:'psa-empty'},t('noChildren'))),
            h('section',{className:'psa-section','aria-label':t('runs')},h('div',{className:'psa-heading'},h('h2',null,t('runs'))),
              h('div',{className:'psa-list'},data.runs.map(r=>h('article',{className:'psa-item',key:r.id},h('div',{className:'psa-row'},h('div',null,h('strong',null,r.product),h('p',{className:'psa-muted psa-fine'},`${t('started')}: ${date(r.startedAt)}`)),h(Badge,{status:r.status})),r.error&&h('p',{className:'psa-error-text'},t('submissionFailed'))))),
              !data.runs.length&&h('p',{className:'psa-empty'},t('noRuns')),h('p',{className:'psa-note'},t('history'))),
            h('footer',{className:'psa-footer'},h('span',null,`${t('updated')}: ${date(data.updatedAt)}`),h('span',null,t('auto'))))
        ))
      }
      ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:PANEL,order:110,label:()=>t('panel'),locale:NS},Icon))
      ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:PANEL},Page))
    }
    return { name:'product-subagents',inject:['slots','locale'],apply }
  },
})
