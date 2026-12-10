const main = document.querySelector('main');
const search = document.querySelector('#search');
const nav = document.querySelector('.topnav');
const fleet = document.querySelector('#fleet');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const docLink = key => {
  const [title,url] = sources[key];
  return '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(title) + '</a>';
};
const abbreviations = {MikroTik:'MK',Nokia:'NK',Juniper:'JN',Cisco:'CS',Aviat:'AV',Cambium:'CB'};
const routes = ['device','compare','tools'];
const tiers = [['router','Routers'],['radio','Backhaul']];
let state = {view:'device',device:devices[0],topic:'All topics',term:''};

function linkFor(device,term) {
  return '#device=' + device.id + (term ? '&term=' + term.id : '');
}

function readRoute() {
  const params = new URLSearchParams(location.hash.slice(1));
  state.device = devices.find(device => device.id === params.get('device')) || state.device;
  const view = params.get('view');
  state.view = routes.includes(view) ? view : 'device';
  state.term = params.get('term') || '';
  state.topic = 'All topics';
}

function renderNavigation() {
  for (const button of nav.querySelectorAll('button')) {
    const current = !search.value.trim() && state.view === button.dataset.view;
    if (current) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  for (const cord of fleet.querySelectorAll('a')) {
    const current = !search.value.trim() && state.view === 'device' && state.device.id === cord.dataset.device;
    if (current) cord.setAttribute('aria-current','page');
    else cord.removeAttribute('aria-current');
  }
}

function termCard(entry, device, expanded, showScope = false) {
  const applies = devices.filter(candidate => belongs(entry,candidate));
  const label = showScope ? '<span class="results-label">' + esc(entry.scope === 'router' ? 'Router reference' : entry.scope === 'radio' ? 'Backhaul reference' : applies.length === 1 ? applies[0].name : applies[0].vendor) + '</span>' : '';
  const locationLabels = {
    'Bridge VLAN table':'Bridge › VLANs and Ports',
    'RouterOS bridge admission fields':'Bridge › Ports',
    'Bridge hardware offload':'Bridge › Ports',
    'L3 hardware offloading':'Switch › Switch and Ports (supported models)',
    'RouterOS v7 routing filters':'Routing › Filters',
    'PCQ classifier and rate':'Queues › Queue Types',
    'PCQ substream and total limits':'Queues › Queue Types',
    'Interface queue and queue tree':'Queues › Interface Queues and Queue Tree',
    'Connection tracking and FastTrack':'IP › Firewall',
    'PPPoE profiles and sessions':'PPP › Profiles and Active Connections'
  };
  const location = locationLabels[entry.title];
  const source = entry.source || (entry.scope === 'router' || entry.scope === 'radio' ? null : applies[0].family === 'mik' ? 'ros' : applies[0].docs[0]);
  const relevant = showScope ? applies.find(candidate => candidate.id === state.device.id) || applies[0] : device;
  return `<details class="term" id="${entry.id}" ${expanded ? 'open' : ''}>
    <summary><span>${label}<strong>${esc(entry.title)}</strong><small>${esc(entry.aliases.replaceAll(';',' ·'))}</small></span><span class="plus" aria-hidden="true"></span></summary>
    <div class="term-body">${location ? '<p class="muted"><strong>WinBox</strong> · ' + esc(location) + '</p>' : ''}<p>${esc(entry.meaning)}</p><p class="example"><strong>NOC example</strong>${esc(entry.example)}</p>
    <div class="term-actions">${source ? docLink(source) : ''}<a href="${linkFor(relevant,entry)}">${showScope ? 'Open in ' + esc(relevant.name) : 'Link to this term'}</a></div></div>
  </details>`;
}

function renderDevice() {
  const device = state.device;
  const sections = ['All topics',...topics[device.type]];
  const available = entries.filter(entry => belongs(entry,device));
  const order = entry => entry.scope === device.id ? 0 : entry.scope === device.family ? 1 : 2;
  const listed = available.filter(entry => state.topic === 'All topics' || entry.topic === state.topic)
    .sort((a,b) => sections.indexOf(a.topic)-sections.indexOf(b.topic) || order(a)-order(b));
  const art = device.type === 'radio'
    ? '<span class="radio-art"><b>◖</b><i>RF LINK</i><b>◗</b></span>'
    : '<div class="face"><p>ETHERNET / SFP</p><span class="ports">' + '<i></i>'.repeat(16) + '</span></div>';
  const shortcuts = device.type === 'radio'
    ? [['Signal level','RSL and RSSI'],['Capacity drop','ACM and fixed modulation'],['Port vs RF fault','Near end and far end alarms']]
    : [['Tagged handoff','Access and trunk'],['Jumbo frames','MTU and frame size'],['Link troubleshooting','CRC and FCS errors']];
  main.innerHTML = `
    <p class="crumb">Fleet <span>/</span> ${esc(device.vendor)} <span>/</span> <b>${esc(device.name)}</b></p>
    <section class="hero" aria-labelledby="device-name"><div class="hero-copy">
      <p class="eyebrow">${esc(device.vendor)} · ${device.type === 'radio' ? 'Microwave backhaul' : 'Router'}</p>
      <h1 id="device-name">${esc(device.name)}</h1><p>${esc(device.summary)}</p>
      <div class="hero-meta"><span>${esc(device.platform)}</span><span>${available.length} reference entries</span></div>
    </div><div class="schematic" aria-hidden="true">${art}</div></section>
    <p class="scope"><strong>Device scope.</strong> ${esc(device.scope)} Shared entries explain the concept. Check the linked vendor reference for feature availability.</p>
    <div class="heading"><h2>Settings and terminology</h2><span id="count">${listed.length} entries</span></div>
    <div class="filters" role="group" aria-label="Topic">${sections.map(topic => `<button aria-pressed="${topic === state.topic}" data-topic="${esc(topic)}">${esc(topic)}</button>`).join('')}</div>
    <div class="content-grid"><div id="terms">${listed.map((entry,index) => termCard(entry,device,state.term === entry.id || !state.term && index === 0)).join('')}</div>
    <aside aria-label="Device resources"><section class="panel"><h3>Official documentation</h3>${device.docs.map(docLink).join('')}</section>
    <section class="panel"><h3>Common lookups</h3>${shortcuts.map(([label,title]) => `<a href="${linkFor(device,available.find(entry => entry.title === title))}">${esc(label)}</a>`).join('')}</section></aside></div>`;
}

function heading(label,title,description) {
  return `<header class="simple-head"><p class="eyebrow">${esc(label)}</p><h1>${esc(title)}</h1><p>${esc(description)}</p></header>`;
}

function renderSearch(query) {
  const normalize = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const tokens = normalize(query).split(/ +/).filter(Boolean);
  const match = value => tokens.length > 0 && tokens.every(token => normalize(value).includes(token));
  const matchDevice = device => match(Object.values(device).join(' '));
  const matching = devices.filter(matchDevice);
  const results = entries.filter(entry => {
    const applicable = devices.filter(device => belongs(entry,device));
    const deviceNames = applicable.map(device=>[device.name,device.vendor,device.platform].join(' '));
    return deviceNames.some(names=>match([entry.title,entry.aliases,entry.topic,entry.meaning,entry.example,names].join(' ')));
  });
  main.innerHTML = heading('Fleet search','Search results','Results for “' + query + '”') +
    (matching.length ? '<div class="result-devices">' + matching.map(device => `<a href="${linkFor(device)}">${esc(device.vendor)} ${esc(device.name)}</a>`).join('') + '</div>' : '') +
    '<div class="heading"><h2>Matching terms</h2><span role="status">' + results.length + ' entries</span></div>' +
    (results.length ? results.map(entry=>termCard(entry,state.device,false,true)).join('') : '<p>Try a model, acronym, or setting such as IXR, ACM, MTU, or PCQ.</p>');
}

function renderCompare() {
  const labels = ['Function','MikroTik RouterOS 7','Nokia SR OS','Juniper Junos','Cisco IOS XR','Microwave backhaul'];
  main.innerHTML = heading('Cross-vendor reference','Compare terms','Find the closest equivalents across platforms. Exact features depend on chassis, firmware and service design.') +
    '<div class="table-wrap" tabindex="0" role="region" aria-label="Cross-vendor terminology comparison"><table><thead><tr>' +
    labels.map(label=>'<th scope="col">'+esc(label)+'</th>').join('') +
    '</tr></thead><tbody>' + compare.map(row=>'<tr><th scope="row">'+esc(row[0])+'</th>'+row.slice(1).map(cell=>'<td>'+esc(cell)+'</td>').join('')+'</tr>').join('') +
    '</tbody></table></div>';
}

const calculations = [
 {title:'Fade margin',desc:'Compare clear-air RSL with the receiver threshold for the same modulation and bandwidth.',fields:[['Clear-air RSL (dBm)',-49,-150,0],['Receiver threshold (dBm)',-67,-150,0]],calc:([rsl,threshold])=>[rsl-threshold,'dB margin']},
 {title:'Counter rate',desc:'Convert an increase in byte counts over a sample interval to decimal megabits per second.',fields:[['Byte increase',600000000,0,Number.MAX_SAFE_INTEGER],['Sample interval (seconds)',10,0.001,Number.MAX_SAFE_INTEGER]],calc:([delta,seconds])=>[delta*8/seconds/1000000,'Mb/s']},
 {title:'Ethernet frame budget',desc:'Ethernet II with a 14-byte header and 4-byte FCS. Add tags and labels. Preamble, interframe gap and tunnel-specific overhead are outside this estimate.',fields:[['Layer 3 packet (bytes)',1500,0,65535],['VLAN tags',1,0,16],['MPLS labels',2,0,64]],calc:([packet,tags,labels])=>[packet+18+tags*4+labels*4,'bytes including FCS']},
 {title:'Backhaul capacity headroom',desc:'Compare measured offered load with current usable RF payload capacity in the same direction.',fields:[['Current capacity (Mb/s)',350,0,1000000],['Offered load (Mb/s)',475,0,1000000]],calc:([capacity,offered])=>[Math.abs(capacity-offered),capacity >= offered ? 'Mb/s available' : 'Mb/s over capacity']}
];

function calculate(form) {
  const config = calculations[Number(form.dataset.calculation)];
  const inputs = [...form.querySelectorAll('input')];
  const output = form.querySelector('output');
  if (inputs.some(input=>!input.validity.valid || !Number.isFinite(input.valueAsNumber))) {
    output.textContent = 'Enter values in the allowed range.';
    return;
  }
  const [value,unit] = config.calc(inputs.map(input=>input.valueAsNumber));
  output.textContent = new Intl.NumberFormat('en-US',{maximumFractionDigits:4}).format(value) + ' ' + unit;
}

function renderTools() {
  main.innerHTML = heading('Turn-up tools','Field calculators','Work through common link and traffic measurements using your own numbers.') +
    '<div class="calcs">'+calculations.map((item,index)=>`<form class="calc" data-calculation="${index}"><h2>${esc(item.title)}</h2><p>${esc(item.desc)}</p><div class="fields">${item.fields.map(([label,value,min,max],field)=>`<label>${esc(label)}<input id="calc-${index}-${field}" type="number" value="${value}" min="${min}" max="${max}" step="${index === 2 || index === 1 && field === 0 ? '1' : 'any'}" required></label>`).join('')}</div><output aria-live="polite" for="${item.fields.map((_,field)=>'calc-'+index+'-'+field).join(' ')}"></output></form>`).join('')+'</div>';
  main.querySelectorAll('form').forEach(calculate);
}

function render() {
  renderNavigation();
  const query = search.value.trim();
  if (query) renderSearch(query);
  else if (state.view === 'compare') renderCompare();
  else if (state.view === 'tools') renderTools();
  else renderDevice();
}

document.querySelector('#fleet-count').textContent = devices.length;
fleet.innerHTML = tiers.map(([type,label]) => `<section class="fleet-group"><h3>${label}</h3>${devices.filter(device=>device.type===type).map(device => `<a class="device" data-device="${device.id}" href="${linkFor(device)}"><span class="vendor-icon" aria-hidden="true">${abbreviations[device.vendor]}</span><span><strong>${esc(device.name)}</strong><small>${esc(device.vendor)}</small></span></a>`).join('')}</section>`).join('');
function navigate(hash) {
  search.value = '';
  if (location.hash === hash) syncRoute();
  else location.hash = hash;
}

function syncRoute() {
  search.value = '';
  readRoute();
  render();
  const entry = document.getElementById(state.term);
  if (entry) {
    entry.scrollIntoView({block:'center'});
    entry.querySelector('summary').focus({preventScroll:true});
  } else window.scrollTo(0,0);
}

document.addEventListener('click',event=>{
  const view = event.target.closest('[data-view]');
  if (view) {
    navigate(view.dataset.view === 'device' ? linkFor(state.device) : '#view='+view.dataset.view);
    return;
  }
  const local = event.target.closest('a[href^="#device="]');
  if (local && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    navigate(local.hash);
    return;
  }
  const tab = event.target.closest('[data-topic]');
  if (tab) {
    state.topic = tab.dataset.topic;
    state.term = '';
    if (new URLSearchParams(location.hash.slice(1)).has('term')) history.replaceState(null,'',linkFor(state.device));
    render();
    [...main.querySelectorAll('[data-topic]')].find(button=>button.dataset.topic===state.topic).focus();
  }
});
search.addEventListener('input',render);
document.addEventListener('keydown',event=>{
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.target.closest('input, textarea, select, [contenteditable]')) {
    event.preventDefault();
    search.focus();
  }
  if (event.key === 'Escape' && document.activeElement === search && search.value) {
    search.value = '';
    render();
  }
});
main.addEventListener('input',event=>{
  const form = event.target.closest('[data-calculation]');
  if (form) calculate(form);
});
main.addEventListener('submit',event=>event.preventDefault());
window.addEventListener('hashchange',syncRoute);
syncRoute();
