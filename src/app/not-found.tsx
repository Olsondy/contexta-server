import { ArrowUpRight, Search } from 'lucide-react'
import Image from 'next/image'
import '@/styles/status-page.css'

export default function NotFound() {
  return (
    <div className="status-page">
      <header className="status-top">
        <div className="status-brand">
          <Image
            className="status-logo"
            src="/brand/edition-loom-quill-thread-light.svg"
            width={36}
            height={36}
            alt=""
          />
          <span>
            <span className="status-brand-name">Edition Loom</span>
            <span className="status-brand-sub">Content Operations Studio</span>
          </span>
        </div>
        <span className="status-top-note">EDITION LOOM / 404</span>
      </header>
      <main className="status-main">
        <div className="status-copy">
          <div className="status-eyebrow">PAGE NOT FOUND</div>
          <h1 className="status-title">这页暂时找不到了。</h1>
          <p className="status-description">
            链接可能有误，或者页面已经移动。
            <br />
            回到首页，继续从这里开始。
          </p>
          <div className="status-actions">
            <a className="status-primary" href="/">
              返回首页 <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          </div>
        </div>
        <div className="status-art" aria-hidden="true">
          <div className="status-paper">
            <i className="status-line topline" />
            <i className="status-line mid" />
            <i className="status-line" />
            <i className="status-line short" />
            <div className="status-number">404</div>
          </div>
          <div className="status-float">
            <Search />
          </div>
        </div>
      </main>
      <footer className="status-footer">
        <span>Edition Loom</span>
        <span>Content Operations Studio</span>
      </footer>
    </div>
  )
}
