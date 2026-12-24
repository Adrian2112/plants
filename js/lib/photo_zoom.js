// Touch/desktop gestures for a fullscreen photo lightbox:
//  - pinch to zoom (1x–4x)
//  - double tap / double click to toggle zoom (1x ↔ 2.5x)
//  - drag to pan while zoomed
//  - horizontal swipe at 1x -> onSwipe(direction: 1 next, -1 prev)
//  - single tap at 1x -> onTap()
export class PhotoZoom {
  constructor(container, img, { onSwipe, onTap } = {}) {
    this.container = container
    this.img = img
    this.onSwipe = onSwipe
    this.onTap = onTap
    this.minScale = 1
    this.maxScale = 4
    this.scale = 1
    this.tx = 0
    this.ty = 0
    this.pinching = false
    this.moved = false
    this.lastTapAt = 0
    this.tapTimer = null
    this.lastTouchEnd = 0

    this.handleTouchStart = this.handleTouchStart.bind(this)
    this.handleTouchMove = this.handleTouchMove.bind(this)
    this.handleTouchEnd = this.handleTouchEnd.bind(this)
    this.handleClick = this.handleClick.bind(this)

    container.addEventListener("touchstart", this.handleTouchStart, { passive: true })
    container.addEventListener("touchmove", this.handleTouchMove, { passive: false })
    container.addEventListener("touchend", this.handleTouchEnd, { passive: true })
    container.addEventListener("touchcancel", this.handleTouchEnd, { passive: true })
    img.addEventListener("click", this.handleClick)
    img.style.touchAction = "none"
    img.style.willChange = "transform"
    img.style.userSelect = "none"
  }

  dist(touches) {
    const dx = touches[0].clientX - touches[1].clientX
    const dy = touches[0].clientY - touches[1].clientY
    return Math.hypot(dx, dy)
  }

  mid(touches) {
    return {
      x: (touches[0].clientX + touches[1].clientX) / 2,
      y: (touches[0].clientY + touches[1].clientY) / 2,
    }
  }

  clamp() {
    const maxX = Math.max(0, (this.img.clientWidth * (this.scale - 1)) / 2)
    const maxY = Math.max(0, (this.img.clientHeight * (this.scale - 1)) / 2)
    this.tx = Math.min(maxX, Math.max(-maxX, this.tx))
    this.ty = Math.min(maxY, Math.max(-maxY, this.ty))
  }

  apply() {
    if (this.scale <= 1.01) {
      this.scale = 1
      this.tx = 0
      this.ty = 0
      this.img.style.transform = ""
      return
    }
    this.img.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`
  }

  reset() {
    clearTimeout(this.tapTimer)
    this.scale = 1
    this.tx = 0
    this.ty = 0
    this.pinching = false
    this.apply()
  }

  toggleZoom() {
    if (this.scale > 1) {
      this.reset()
    } else {
      this.scale = 2.5
      this.tx = 0
      this.ty = 0
      this.clamp()
      this.apply()
    }
  }

  ignoreTarget(target) {
    return target?.closest?.("button, a, input, select, .dex-lightbox-nav, .lightbox-nav")
  }

  handleTouchStart(event) {
    if (this.ignoreTarget(event.target)) return
    const touches = event.touches
    clearTimeout(this.tapTimer)
    if (touches.length === 2) {
      this.pinching = true
      this.moved = true
      this.startDist = this.dist(touches)
      this.startScale = this.scale
      this.startMid = this.mid(touches)
      this.startTx = this.tx
      this.startTy = this.ty
    } else if (touches.length === 1) {
      this.pinching = false
      this.moved = false
      this.startX = touches[0].clientX
      this.startY = touches[0].clientY
      this.startTx = this.tx
      this.startTy = this.ty
    }
  }

  handleTouchMove(event) {
    if (this.ignoreTarget(event.target)) return
    const touches = event.touches
    if (this.pinching && touches.length === 2) {
      event.preventDefault()
      const d = this.dist(touches)
      if (this.startDist > 0) {
        this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.startScale * (d / this.startDist)))
      }
      const mid = this.mid(touches)
      this.tx = this.startTx + (mid.x - this.startMid.x)
      this.ty = this.startTy + (mid.y - this.startMid.y)
      this.clamp()
      this.apply()
    } else if (this.scale > 1 && touches.length === 1) {
      event.preventDefault()
      const dx = touches[0].clientX - this.startX
      const dy = touches[0].clientY - this.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this.moved = true
      this.tx = this.startTx + dx
      this.ty = this.startTy + dy
      this.clamp()
      this.apply()
    }
  }

  handleTouchEnd(event) {
    if (this.ignoreTarget(event.target)) return
    this.lastTouchEnd = Date.now()
    if (this.pinching) {
      if (event.touches.length < 2) {
        this.pinching = false
        if (this.scale <= 1.01) this.reset()
        else { this.clamp(); this.apply() }
        if (event.touches.length === 1) {
          this.startX = event.touches[0].clientX
          this.startY = event.touches[0].clientY
          this.startTx = this.tx
          this.startTy = this.ty
        }
      }
      return
    }
    if (event.touches.length === 0 && event.changedTouches.length) {
      const t = event.changedTouches[0]
      const dx = t.clientX - this.startX
      const dy = t.clientY - this.startY
      if (this.scale > 1) {
        if (!this.moved && Math.abs(dx) < 10 && Math.abs(dy) < 10) this.handleTap()
        return
      }
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        this.onSwipe?.(dx < 0 ? 1 : -1)
        return
      }
      if (!this.moved && Math.abs(dx) < 10 && Math.abs(dy) < 10) this.handleTap()
    }
  }

  handleClick(event) {
    event.stopPropagation()
    if (Date.now() - this.lastTouchEnd < 700) return // synthetic click after touch
    this.handleTap()
  }

  handleTap() {
    const now = Date.now()
    if (now - this.lastTapAt < 320) {
      clearTimeout(this.tapTimer)
      this.lastTapAt = 0
      this.toggleZoom()
      return
    }
    this.lastTapAt = now
    this.tapTimer = setTimeout(() => {
      this.lastTapAt = 0
      this.onTap?.()
    }, 280)
  }

  destroy() {
    clearTimeout(this.tapTimer)
    this.container.removeEventListener("touchstart", this.handleTouchStart)
    this.container.removeEventListener("touchmove", this.handleTouchMove)
    this.container.removeEventListener("touchend", this.handleTouchEnd)
    this.container.removeEventListener("touchcancel", this.handleTouchEnd)
    this.img.removeEventListener("click", this.handleClick)
  }
}
