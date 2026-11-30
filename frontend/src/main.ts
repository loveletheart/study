import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './account.css'

createApp(App).mount('#app')

const fontStylesheet = document.createElement('link')
fontStylesheet.rel = 'stylesheet'
fontStylesheet.href =
  'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;450;500;550;600;650;700&family=Noto+Sans+KR:wght@400;450;500;550;600;650;700;750;800&display=swap'
document.head.append(fontStylesheet)
