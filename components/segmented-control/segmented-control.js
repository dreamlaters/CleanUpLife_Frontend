Component({
  properties: {
    items: { type: Array, value: [] },
    value: { type: String, value: '' },
    compact: { type: Boolean, value: false }
  },
  methods: {
    onChange(e) {
      this.triggerEvent('change', { value: e.currentTarget.dataset.value })
    }
  }
})
