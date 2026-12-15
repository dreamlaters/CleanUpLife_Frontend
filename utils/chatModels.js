function modelLabel(model) {
  if (typeof model !== 'string') return '';
  if (model === 'gpt-6.2-sol') return 'GPT-6.2 Sol';
  if (model === 'gpt-6.2-astra') return 'GPT-6.2 Astra';
  return model.trim();
}

function getModelSettings(config, preferred) {
  const models = Array.isArray(config?.models)
    ? [...new Set(config.models.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim()))]
    : [];
  return {
    modelOptions: models.map(value => ({ value, label: modelLabel(value) })),
    model: [preferred, config?.defaultModel, 'gpt-6.2-sol'].find(m => models.includes(m)) || models[0] || ''
  };
}

module.exports = { modelLabel, getModelSettings };
