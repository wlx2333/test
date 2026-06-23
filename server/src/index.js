require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const chatRoutes = require('./routes/chat');

const app = express();
const PORT = process.env.PORT || 3000;

// 中间件
app.use(cors());
app.use(express.json());

// 静态文件（前端页面）
app.use(express.static(path.join(__dirname, '..', '..', 'public')));

// API 路由
app.use('/api', chatRoutes);

// 启动服务
app.listen(PORT, () => {
  console.log('');
  console.log('  🍳  健康助手 已启动');
  console.log(`  🌐  地址: http://localhost:${PORT}`);
  console.log(`  🤖  AI 后端: ${process.env.AI_PROVIDER || 'coze'}`);
  console.log('');
});

module.exports = app;
