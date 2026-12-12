Component({
  properties: { title: String },
  lifetimes: {
    attached() {
      const { statusBarHeight = 24, windowWidth } = wx.getWindowInfo()
      const rect = wx.getMenuButtonBoundingClientRect()
      const inset = rect.height ? Math.max(4, rect.top - statusBarHeight) : 6
      this.setData({
        top: statusBarHeight,
        height: (rect.height || 32) + 2 * inset,
        right: rect.left ? windowWidth - rect.left + 10 : 108
      })
    }
  }
})
