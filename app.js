const $ = id => document.getElementById(id);
function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem('oxide-raid-' + key)) ?? fallback; }
  catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem('oxide-raid-' + key, JSON.stringify(value)); } catch {}
}
const requested = new URLSearchParams(location.search).get('lang');
const lang = document.documentElement.lang === 'ru' ? 'ru' : 'en';
if (requested === 'ru' && lang === 'en' && /^https?:$/.test(location.protocol)) {
  location.replace(new URL('./ru/' + location.hash, location.href));
}
let category = 'all';
const methodsPerPage = 10;
let visibleMethods = methodsPerPage;
let statusTimer;
let plan = read('plan', []);
if (!Array.isArray(plan)) plan = [];
const lifetime = { 'Steel Ball Gun': 150, ...read('lifetimes', {}) };
const measuredPickaxe = { weapon: 'Stonecracker · pickaxe', target: 'Металлическая дверь', hits: 231 };
const hasMeasuredPickaxe = (name, target) => name === measuredPickaxe.weapon && target.name === measuredPickaxe.target;
const lifetimeFor = (name, target) => Object.hasOwn(lifetime, name)
  ? lifetime[name]
  : hasMeasuredPickaxe(name, target) ? measuredPickaxe.hits : null;
const targets = new Map(GAME.targets.map(target => [target.name, target]));
const items = new Map(GAME.items.map(item => [item.name, item]));
const t = key => (lang === 'ru' ? RU : EN)[key] ?? key;
const nameOf = name => lang === 'en' ? EN_NAMES[name] ?? name : name;
const nf = value => new Intl.NumberFormat(lang, { maximumFractionDigits: 5 }).format(value);
const html = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const integer = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const quantityOf = input => Math.min(1000, integer(input.value) ?? 1);
const add = (map, key, amount) => { if (amount) map.set(key, (map.get(key) ?? 0) + amount); };
const element = (tag, classes) => Object.assign(document.createElement(tag), { className: classes });
const replacements = [
  ['Взрывчатка', 1, { 'Порох': 15, 'Бутылка топлива': 2, 'Фрагменты металла': 5 }],
  ['Металлическое лезвие', 1, { 'Фрагменты металла': 30, 'Скрап': 10 }],
  ['Металлическая труба', 1, { 'Металл высокого качества': 2, 'Скрап': 22 }],
  ['Шестерни', 1, { 'Скрап': 35, 'Фрагменты металла': 12, 'Металл высокого качества': 1 }],
  ['Верёвка', 1, { 'Ткань': 12 }],
  ['Порох', 10, { 'Уголь': 15, 'Сера': 10 }],
  ['Бутылка топлива', 2, { 'Животный жир': 2, 'Ткань': 1 }]
];
const isRocket = item => item.name === 'Ракета';
const equipment = item => isRocket(item) ? GAME.launcher : item;
const usesEquipment = item => item.category !== 'explosive' || isRocket(item);

function fromScratch(resources) {
  const result = new Map(resources);
  for (const [component, batch, ingredients] of replacements) {
    const needed = result.get(component);
    if (!needed) continue;
    result.delete(component);
    for (const [material, amount] of Object.entries(ingredients)) add(result, material, amount * Math.ceil(needed / batch));
  }
  return result;
}

function attackTime(item, hits) {
  if (hits === null) return null;
  const fuse = { 'Заряд с таймером (C4)': 10, 'Военная граната': 3, 'Самодельная граната': 5 }[item.name];
  const interval = item.interval ?? (item.rpm > 0 ? 60 / item.rpm : null);
  if (isRocket(item)) return Math.max(0, hits - 1) * (GAME.launcher.reload || 5);
  if (fuse) return hits * fuse;
  return interval === null ? null : hits * interval;
}

function attacks(target, item, count) {
  const coefficient = protection[target.profile][item.type];
  let damage = item.base === null || coefficient === undefined ? null : Math.round(item.base * (1 - coefficient) * 1e5) / 1e5;
  if (item.category === 'ranged' && item.projectiles > 1) damage = null;
  if (item.name === 'Chainsaw' && target.profile !== 'wood' || item.base === 0) damage = 0;
  const hits = damage > 0 ? count * Math.ceil(target.hp / damage - 1e-9) : null;
  return { item, target, count, damage, hits, time: attackTime(item, hits) };
}

function calculateCosts(lines) {
  const direct = new Map();
  const consumables = new Map();
  const equipmentUses = new Map();
  const weapons = new Map();
  let partial = false;
  for (const { item, target, hits } of lines) {
    if (hits === null) { partial = true; continue; }
    if (item.category === 'ranged') {
      const type = ammoTypes[item.name];
      if (type) add(consumables, type, hits);
      else partial = true;
    } else if (item.category === 'explosive') {
      if (!Object.keys(item.recipe).length) partial = true;
      for (const [name, amount] of Object.entries(item.recipe)) add(direct, name, hits * amount);
    }
    if (usesEquipment(item)) {
      const name = equipment(item).name;
      add(equipmentUses, JSON.stringify([name, integer(lifetimeFor(name, target))]), hits);
    }
  }
  for (const [type, hits] of consumables) {
    const info = ammo[type];
    const batches = Math.ceil(hits / info.yield);
    const ingredients = { 'Древесина': info.wood, 'Камень': info.stone, 'Порох': info.powder, 'Фрагменты металла': info.metal };
    for (const [name, amount] of Object.entries(ingredients)) add(direct, name, batches * (amount ?? 0));
  }
  for (const [key, hits] of equipmentUses) {
    const [name, limit] = JSON.parse(key);
    const recipe = name === GAME.launcher.name ? GAME.launcher.recipe : items.get(name).recipe;
    if (!limit || !Object.keys(recipe).length) { partial = true; continue; }
    const count = Math.ceil(hits / limit);
    add(weapons, name, count);
    for (const [name, amount] of Object.entries(recipe)) add(direct, name, count * amount);
  }
  return { direct, raw: fromScratch(direct), weapons, partial };
}

function duration(time) {
  if (time === null) return '—';
  const whole = Math.ceil(time - 1e-9);
  const parts = [[Math.floor(whole / 3600), 'hours'], [Math.floor(whole / 60) % 60, 'minutes'], [whole % 60, 'seconds']];
  return parts.filter(([number]) => number > 0).map(([number, unit]) => nf(number) + ' ' + t(unit)).join(' ') || '0 ' + t('seconds');
}
function chips(map) {
  return [...map].map(([name, amount]) => '<span class="chip">' + html(nameOf(name)) + ' <strong>×' + nf(amount) + '</strong></span>').join('');
}
function localizedChoices(select, values) {
  const previous = select.value;
  select.replaceChildren(...values.map(name => new Option(nameOf(name), name)));
  if (values.includes(previous)) select.value = previous;
}
function setLanguage() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-copy]').forEach(node => node.textContent = t(node.dataset.copy));
  localizedChoices($('target'), [...targets.keys()]);
  localizedChoices($('material'), materials);
  $('material').setAttribute('aria-label', t('material'));
  $('categories').replaceChildren(...['all', 'explosive', 'ranged', 'melee'].map(key => {
    const btn = element('button', '');
    btn.type = 'button';
    btn.textContent = t(key);
    btn.dataset.category = key;
    btn.setAttribute('aria-pressed', key === category);
    return btn;
  }));
  update();
}

function showMethods() {
  const target = targets.get($('target').value);
  if (!target) return;
  $('target-info').innerHTML = '<strong>' + nf(target.hp) + ' HP</strong>' +
    (Object.keys(target.recipe).length ? '<p class="item-sub">' + t('targetCraft') + '</p><div class="totals">' + chips(new Map(Object.entries(target.recipe))) + '</div>' : '');
  const mode = $('sort').value;
  $('material').hidden = mode !== 'material';
  const query = $('weapon-search').value.trim().toLowerCase();
  const list = GAME.items.filter(item =>
    (category === 'all' || item.category === category) &&
    (!query || [item.name, EN_NAMES[item.name], nameOf(item.name)].some(name => name?.toLowerCase().includes(query)))
  ).map(item => {
    const line = attacks(target, item, quantityOf($('quantity')));
    return { line, cost: calculateCosts([line]) };
  });
  const metric = ({ line, cost }) => {
    if (mode === 'time') return line.time ?? Infinity;
    if (mode === 'time-desc') return line.time === null ? Infinity : -line.time;
    if (mode === 'sulfur') return cost.raw.get('Сера') ?? Infinity;
    if (mode === 'material') return cost.raw.get($('material').value) ?? Infinity;
    return line.hits ?? Infinity;
  };
  list.sort((a, b) => metric(a) - metric(b));
  $('method-count').textContent = list.length ? nf(Math.min(visibleMethods, list.length)) + ' / ' + nf(list.length) + ' · ' + t('methodsShown') : t('noMatch');
  $('more-methods').hidden = list.length <= visibleMethods;
  const open = new Set([...document.querySelectorAll('#methods details[open]')].map(detail => detail.dataset.item));
  $('methods').innerHTML = list.slice(0, visibleMethods).map(({ line, cost }) => {
    const { item, hits, time, damage } = line;
    const key = html(item.name);
    const stats = [['base', item.base], ['rpm', item.rpm], ['magazine', item.magazine], ['reload', item.reload],
      ['range', item.distance], ['spread', item.spread], ['durability', item.durability]]
      .filter(([, value]) => Number.isFinite(value)).map(([label, value]) => '<span class="chip">' + t(label) + ' <strong>' + nf(value) + '</strong></span>').join('');
    const outcome = hits === null ? t(damage === 0 ? 'immune' : 'unknown') :
      nf(damage) + ' ' + t('perHit') + ' · ' + nf(hits) + ' ' + t('hitsUnit') + ' · ' + duration(time);
    const gear = equipment(item);
    const limit = lifetimeFor(gear.name, target) ?? '';
    const measurement = hasMeasuredPickaxe(gear.name, target) ? '<p>' + t('pickaxeMeasurement') + '</p>' : '';
    const wear = hits !== null && usesEquipment(item)
      ? '<label>' + t('remaining') + ' · ' + t(item.category === 'melee' ? 'strikes' : 'shots') +
      '<input type="number" min="1" step="1" data-life="' + html(gear.name) + '" value="' + html(limit) + '"></label>' : '';
    const icon = ITEM_ICONS[item.name]
      ? '<img class="method-icon" width="44" height="44" alt="" loading="lazy" src="' + html(ICON_BASE + ITEM_ICONS[item.name]) + '">'
      : '<span class="method-icon method-icon-fallback" aria-hidden="true">' + html(nameOf(item.name).trim().slice(0, 1)) + '</span>';
    return '<article class="method"><div class="method-identity">' + icon + '<div><h3>' + html(nameOf(item.name)) + '</h3><p class="item-sub">' + outcome +
      '</p></div></div><button class="action" type="button" data-add="' + key + '"' + (hits === null ? ' disabled' : '') + '>' + t('add') +
      '</button><details data-item="' + key + '"' + (open.has(item.name) ? ' open' : '') + '><summary>' + t('details') +
      '</summary><div class="detail-body"><div>' + stats + '</div>' + wear + measurement +
      (cost.weapons.size ? '<div>' + [...cost.weapons].map(([name, amount]) => html(nameOf(name)) + ' ×' + nf(amount)).join(', ') + '</div>' : '') +
      (cost.direct.size ? '<p>' + t('direct') + '</p><div>' + chips(cost.direct) + '</div><p>' + t('raw') + '</p><div>' + chips(cost.raw) + '</div>' : '<p>' + t('none') + '</p>') +
      (hits !== null && cost.partial ? '<p>' + t('partial') + '</p>' : '') + '</div></details></article>';
  }).join('');
}

const explosiveNames = ['Заряд с таймером (C4)', 'Ракета', 'Военная граната', 'Самодельная граната'];
const selectedExplosives = new Set(explosiveNames);
let optimizerChoice = null;

function cheapestMix(target, allowed) {
  // Damage is stored in hundredths of HP. Powder slots represent exact units before batch rounding.
  const hp = Math.round(target.hp * 100);
  const options = allowed.map(name => {
    const item = items.get(name);
    const damage = Math.round(attacks(target, item, 1).damage * 100);
    const powder = (item.recipe['Порох'] ?? 0) + 15 * (item.recipe['Взрывчатка'] ?? 0);
    return { name, damage, powder };
  }).filter(({ damage, powder }) => damage > 0 && powder > 0);
  if (!options.length) return [];
  const budget = Math.min(...options.map(({ damage, powder }) => Math.ceil(hp / damage) * powder));
  const bestDamage = new Int32Array(budget + 1).fill(-1);
  const previous = new Int8Array(budget + 1).fill(-1);
  bestDamage[0] = 0;
  for (let cost = 1; cost <= budget; cost++) {
    for (const [index, { damage, powder }] of options.entries()) {
      if (cost < powder || bestDamage[cost - powder] < 0) continue;
      const candidate = bestDamage[cost - powder] + damage;
      if (candidate <= bestDamage[cost]) continue;
      bestDamage[cost] = candidate;
      previous[cost] = index;
    }
    if (bestDamage[cost] < hp) continue;
    const counts = new Map();
    let left = cost;
    while (left > 0) {
      const option = options[previous[left]];
      add(counts, option.name, 1);
      left -= option.powder;
    }
    return explosiveNames.filter(name => counts.has(name)).map(name => ({ name, amount: counts.get(name) }));
  }
  return [];
}

function mixedAttacks(target, mix, count) {
  return mix.map(({ name, amount }) => {
    const item = items.get(name);
    const hits = amount * count;
    return { item, target, count, hits, time: attackTime(item, hits) };
  });
}

function showOptimizer() {
  const target = targets.get($('target').value);
  const count = quantityOf($('quantity'));
  const mix = cheapestMix(target, [...selectedExplosives]);
  optimizerChoice = mix.length ? { target: target.name, count, mix } : null;
  $('optimizer-add').disabled = !optimizerChoice;
  if (!optimizerChoice) {
    $('optimizer-result').textContent = t('optimizerEmpty');
    return;
  }
  const cost = calculateCosts(mixedAttacks(target, mix, count));
  const sulfur = cost.raw.get('Сера') ?? 0;
  const bestSingle = Math.min(...[...selectedExplosives].map(name => {
    const line = attacks(target, items.get(name), count);
    return line.hits ? calculateCosts([line]).raw.get('Сера') ?? Infinity : Infinity;
  }));
  $('optimizer-result').innerHTML =
    '<p>' + html(nameOf(target.name)) + ' ×' + nf(count) + '</p>' +
    '<p class="optimizer-sulfur"><strong>' + nf(sulfur) + '</strong> ' + t('sulfurLabel') + '</p>' +
    (bestSingle > sulfur ? '<p class="item-sub">' + t('optimizerSaving') + ' ' + nf(bestSingle - sulfur) + ' ' + t('sulfurLabel') + '</p>' : '') +
    '<div class="totals">' + chips(new Map(mix.map(({ name, amount }) => [name, amount * count]))) + '</div>' +
    '<details><summary>' + t('raw') + '</summary><div class="totals">' + chips(cost.raw) + '</div></details>' +
    (mix.some(({ name }) => name === 'Самодельная граната') ? '<p class="item-sub">' + t('optimizerFuse') + '</p>' : '');
}

function showPlan() {
  const lines = plan.map(({ target, item, count, mix }) => {
    const structure = targets.get(target);
    if (!mix) {
      const line = attacks(structure, items.get(item), count);
      return { ...line, label: html(nameOf(line.item.name)), parts: [line] };
    }
    const parts = mixedAttacks(structure, mix, count);
    return {
      target: structure, count, parts,
      label: parts.map(part => html(nameOf(part.item.name)) + ' ×' + nf(part.hits)).join(' + '),
      hits: parts.reduce((sum, part) => sum + part.hits, 0),
      time: parts.reduce((sum, part) => sum + part.time, 0)
    };
  });
  $('plan-count').textContent = nf(lines.reduce((sum, line) => sum + Number(line.count), 0));
  $('clear').disabled = !lines.length;
  $('plan-list').innerHTML = lines.length ? lines.map((line, index) =>
    '<div class="plan-line"><div><strong>' + html(nameOf(line.target.name)) + '</strong><p class="item-sub">' +
    line.label + ' · ' + (line.hits === null ? '—' : nf(line.hits)) + ' ' + t('hitsUnit') + ' · ' + duration(line.time) +
    '</p></div><label>' + t('quantity') + '<input type="number" min="1" max="1000" step="1" value="' + line.count + '" data-count="' + index +
    '"></label><button type="button" class="action secondary" data-remove="' + index + '">' + t('remove') + '</button></div>'
  ).join('') : '<p class="empty">' + t('empty') + '</p>';
  const cost = calculateCosts(lines.flatMap(line => line.parts));
  const time = lines.reduce((sum, line) => sum + (line.time ?? 0), 0);
  $('totals').innerHTML = !lines.length ? '' :
    '<span class="chip">' + t('duration') + ' <strong>' + (lines.some(line => line.time !== null) ? duration(time) : '—') + '</strong></span>' +
    chips(cost.raw) + [...cost.weapons].map(([name, count]) => '<span class="chip">' + html(nameOf(name)) + ' <strong>×' + nf(count) + '</strong></span>').join('') +
    (cost.partial ? '<p class="item-sub">' + t('partial') + '</p>' : '') +
    (lines.some(line => line.time === null) ? '<p class="item-sub">' + t('timePartial') + '</p>' : '');
}

function update() { showMethods(); showOptimizer(); showPlan(); }
function savePlan() { save('plan', plan); showPlan(); }
plan = plan.filter(line => {
  if (!line || !targets.has(line.target) || !integer(line.count) || line.count > 1000) return false;
  if (!line.mix) return items.has(line.item);
  return Array.isArray(line.mix) && line.mix.length > 0 && line.mix.every(part =>
    part && explosiveNames.includes(part.name) && integer(part.amount)
  );
});
const materials = [...new Set([
  ...GAME.items.flatMap(item => Object.keys(item.recipe)), ...replacements.flatMap(([, , ingredients]) => Object.keys(ingredients))
])].sort();
$('target').replaceChildren(...GAME.targets.map(target => new Option(target.name, target.name)));
$('target').value = 'Металлическая дверь';
$('material').replaceChildren(...materials.map(name => new Option(name, name)));
$('material').value = 'Фрагменты металла';
$('target').addEventListener('change', () => { showMethods(); showOptimizer(); });
$('quantity').addEventListener('input', () => { showMethods(); showOptimizer(); });
$('sort').addEventListener('change', showMethods);
$('material').addEventListener('change', showMethods);
$('weapon-search').addEventListener('input', () => {
  visibleMethods = methodsPerPage;
  showMethods();
});
$('more-methods').addEventListener('click', () => {
  visibleMethods += methodsPerPage;
  showMethods();
});
$('categories').addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  category = button.dataset.category;
  visibleMethods = methodsPerPage;
  for (const btn of $('categories').children) btn.setAttribute('aria-pressed', btn === button);
  showMethods();
});
$('methods').addEventListener('click', event => {
  const button = event.target.closest('[data-add]');
  if (!button || button.disabled) return;
  plan.push({ target: $('target').value, item: button.dataset.add, count: quantityOf($('quantity')) });
  savePlan();
  $('plan-status').textContent = t('added') + ' · ' + nameOf(button.dataset.add);
  $('plan-status').classList.add('visible');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => $('plan-status').classList.remove('visible'), 2600);
});
$('methods').addEventListener('change', event => {
  const key = event.target.dataset.life;
  if (!key) return;
  const value = integer(event.target.value);
  if (value) lifetime[key] = value;
  else lifetime[key] = null;
  save('lifetimes', lifetime);
  update();
});
$('plan-list').addEventListener('click', event => {
  const button = event.target.closest('[data-remove]');
  if (!button) return;
  plan.splice(Number(button.dataset.remove), 1);
  savePlan();
});
$('plan-list').addEventListener('change', event => {
  const index = event.target.dataset.count;
  if (index === undefined) return;
  plan[index].count = quantityOf(event.target);
  savePlan();
});
$('clear').addEventListener('click', () => { plan = []; savePlan(); });
for (const name of explosiveNames) {
  const choice = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = true;
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) selectedExplosives.add(name);
    else selectedExplosives.delete(name);
    showOptimizer();
  });
  choice.append(checkbox, nameOf(name));
  $('optimizer-choices').append(choice);
}
$('optimizer-add').addEventListener('click', () => {
  if (!optimizerChoice) return;
  plan.push({ ...optimizerChoice });
  savePlan();
  $('plan').scrollIntoView({ block: 'start' });
});
const estimateNote = element('p', 'footnote');
estimateNote.dataset.copy = 'targetTime';
document.querySelector('.dashboard').after(estimateNote);
setLanguage();
