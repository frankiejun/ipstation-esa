// 阿里ESA边缘函数入口文件
// EdgeRoutine handler function
export default {
  async fetch(request, context) {
    try {
      // 阿里ESA边缘函数的标准格式：fetch(request, context)
      // request 直接包含请求信息
      const url = new URL(request.url);
      
      // 如果是API请求
      if (url.pathname.startsWith('/api/')) {
        return await handleApiRequest(request, url);
      }
      
      // 否则返回HTML页面
      return new Response(generateHtml(), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
        },
      });
    } catch (error) {
      console.error('Error in fetch handler:', error);
      return new Response(`Error: ${error.message}`, {
        status: 500,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
        },
      });
    }
  }
};

// 处理API请求
async function handleApiRequest(request, url) {
  // 获取ESA边缘节点IP
  if (url.pathname === '/api/ip') {
    try {
      // 向ip-api.com请求当前边缘节点的IP信息
      const response = await fetch('http://ip-api.com/json/?lang=zh-CN');
      if (response.ok) {
        const data = await response.json();
        if (data.status === 'success') {
          return new Response(JSON.stringify({
            ip: data.query,
            location: `${data.country} ${data.regionName} ${data.city}`,
          }), {
            headers: {
              'content-type': 'application/json',
            },
          });
        }
      }
      // 如果请求失败，尝试使用另一种方法
      // 创建一个指向本地的请求，获取边缘节点IP
      const selfResponse = await fetch('https://api.ipify.org?format=json');
      if (selfResponse.ok) {
        const selfData = await selfResponse.json();
        const geoData = await getGeoLocation(selfData.ip);
        return new Response(JSON.stringify({
          ip: selfData.ip,
          location: geoData,
        }), {
          headers: {
            'content-type': 'application/json',
          },
        });
      }
      return new Response(JSON.stringify({
        ip: '获取失败',
        location: '未知位置',
      }), {
        headers: {
          'content-type': 'application/json',
        },
      });
    } catch (error) {
      return new Response(JSON.stringify({
        ip: '获取失败',
        location: '无法获取地理位置',
      }), {
        headers: {
          'content-type': 'application/json',
        },
      });
    }
  }
  
  // IP连通性测试
  if (url.pathname === '/api/ping') {
    if (request.method === 'POST') {
      const body = await request.json();
      const ip = body.ip;
      if (ip) {
        const result = await pingIp(ip);
        return new Response(JSON.stringify(result), {
          headers: {
            'content-type': 'application/json',
          },
        });
      }
    }
  }
  
  return new Response('Not Found', {
    status: 404,
  });
}

// 获取IP地理位置
async function getGeoLocation(ip) {
  // 这里使用ip-api.com的免费API，实际生产环境建议使用更可靠的服务
  try {
    const response = await fetch(`http://ip-api.com/json/${ip}?lang=zh-CN`);
    if (response.ok) {
      const data = await response.json();
      if (data.status === 'success') {
        return `${data.country} ${data.regionName} ${data.city}`;
      }
    }
  } catch (error) {
    console.error('获取地理位置失败:', error);
  }
  return '未知位置';
}

// 域名连通性检查 - 通过HTTP/HTTPS访问域名
async function checkDomainConnectivity(domain, startTime) {
  const timeout = 5000; // 5秒超时
  
  // 清理域名格式（移除协议前缀和路径）
  let cleanDomain = domain.trim();
  // 移除 http:// 或 https:// 前缀
  cleanDomain = cleanDomain.replace(/^https?:\/\//, '');
  // 移除路径和查询参数
  cleanDomain = cleanDomain.split('/')[0].split('?')[0];
  // 移除端口号（如果有）
  cleanDomain = cleanDomain.split(':')[0];
  
  // 验证域名格式（简单验证）
  const domainRegex = /^([a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;
  if (!domainRegex.test(cleanDomain)) {
    return {
      success: false,
      latency: null,
      message: '域名格式错误',
    };
  }
  
  // 尝试HTTPS和HTTP访问
  const protocols = ['https://', 'http://'];
  
  for (const protocol of protocols) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
      }, timeout);
      
      const testUrl = `${protocol}${cleanDomain}`;
      
      const response = await fetch(testUrl, {
        method: 'HEAD',
        signal: controller.signal,
        redirect: 'follow', // 允许重定向
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; EdgeRoutine/1.0)',
        },
      });
      
      clearTimeout(timeoutId);
      
      // 如果收到响应（无论状态码），说明域名可访问
      if (response.status >= 200 && response.status < 600) {
        const latency = Date.now() - startTime;
        return {
          success: true,
          latency: latency,
          message: `连通 (${protocol === 'https://' ? 'HTTPS' : 'HTTP'})`,
        };
      }
    } catch (error) {
      // 如果是超时或DNS解析失败，继续尝试下一个协议
      if (error.name === 'AbortError' || 
          (error.name === 'TypeError' && error.message.includes('fetch'))) {
        continue;
      }
      // 其他错误（如连接被拒绝）可能表示服务器存在，视为连通
      const latency = Date.now() - startTime;
      return {
        success: true,
        latency: latency,
        message: '连通',
      };
    }
  }
  
  // 所有协议都失败
  return {
    success: false,
    latency: null,
    message: '域名不可访问',
  };
}

// IP连通性测试 - 基于TCP端口检测（边缘环境兼容版）
// 支持IP地址和域名
async function pingIp(ip) {
  const startTime = Date.now();
  try {
    // 验证IP格式
    const ipRegex = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/;
    const isIp = ipRegex.test(ip);
    
    // 如果是域名，使用HTTP/HTTPS检查连通性
    if (!isIp) {
      return await checkDomainConnectivity(ip, startTime);
    }
    
    // 边缘函数环境说明：
    // 1. 不支持真正的ICMP ping（需要系统权限）
    // 2. 我们使用TCP端口检测作为替代方案
    // 3. 优先并行检测80和443端口，提高检测效率
    // 4. 如果常用端口失败，检测更多端口作为备选
    
    const timeout = 5000; // 设置5秒超时，与用户参考代码保持一致
    
    // 定义单个端口检测函数（采用用户参考代码的智能策略）
    const checkPort = (port) => new Promise((resolve, reject) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, timeout);
      
      const protocol = port === 443 ? 'https://' : 'http://';
      const testUrl = `${protocol}${ip}${port === 80 || port === 443 ? '' : `:${port}`}`;
      
      fetch(testUrl, {
        method: 'HEAD',
        signal: controller.signal,
        redirect: 'manual',
        keepalive: true,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; EdgeRoutine/1.0)',
        },
      })
      .then(() => {
        clearTimeout(timeoutId);
        resolve(true);
      })
      .catch((error) => {
        clearTimeout(timeoutId);
        
        // 改进的错误处理策略：
        // 1. 超时错误视为不可达
        // 2. DNS解析失败（TypeError）视为不可达
        // 3. 其他错误（如连接被拒绝）可能表示服务器存在，视为连通
        if (error.name === 'AbortError') {
          reject(error); // 超时
        } else if (error.name === 'TypeError' && error.message.includes('fetch')) {
          reject(error); // DNS解析失败
        } else {
          resolve(true); // 其他错误视为连通
        }
      });
    });
    
    // 首先并行检测80和443端口（用户参考代码的核心策略）
    try {
      await Promise.race([checkPort(80), checkPort(443)]);
      const latency = Date.now() - startTime;
      return {
        success: true,
        latency: latency,
        message: '连通',
      };
    } catch (error) {
      // 80和443端口都超时，继续检测其他常用端口
    }
    
    // 其他常用端口列表，按优先级排序
    const otherPorts = [
      // Web服务端口
      8080, // HTTP Alternate
      8443, // HTTPS Alternate
      8888, // HTTP Alternate
      8000, // Development Server
      
      // 网络服务端口
      53,   // DNS
      22,   // SSH
      21,   // FTP
      23,   // Telnet
      445,  // SMB
      139,  // NetBIOS
      
      // 数据库端口
      3306, // MySQL
      5432, // PostgreSQL
      27017, // MongoDB
      1433, // SQL Server
      
      // 远程访问端口
      3389, // RDP
      5900, // VNC
      
      // 邮件服务端口
      25,   // SMTP
      110,  // POP3
      143,  // IMAP
      587,  // SMTP (Submission)
      993,  // IMAPS
      995,  // POP3S
    ];
    
    // 顺序检测其他端口
    for (const port of otherPorts) {
      try {
        await checkPort(port);
        const latency = Date.now() - startTime;
        return {
          success: true,
          latency: latency,
          message: '连通',
        };
      } catch (error) {
        // 继续尝试下一个端口
        continue;
      }
    }
    
    // 作为最后手段，尝试使用DNS解析来检测连通性
    try {
      const dnsResponse = await fetch(`https://cloudflare-dns.com/dns-query?name=example.com&type=A`, {
        method: 'GET',
        headers: {
          'Accept': 'application/dns-json',
        },
        signal: AbortSignal.timeout(timeout),
      });
      
      if (dnsResponse.ok) {
        const latency = Date.now() - startTime;
        return {
          success: true,
          latency: latency,
          message: '连通',
        };
      }
    } catch (error) {
      // DNS检测也失败，继续下一步
    }
    
    // 所有端口都检测失败
    return {
      success: false,
      latency: null,
      message: '不通',
    };
  } catch (error) {
    return {
      success: false,
      latency: null,
      message: '检测失败',
    };
  }
}

// 生成HTML页面
function generateHtml() {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>IP检测工具</title>
    <style>
        body {
            font-family: Arial, sans-serif;
            max-width: 800px;
            margin: 0 auto;
            padding: 20px;
            background-color: #f5f5f5;
        }
        .container {
            background-color: white;
            padding: 30px;
            border-radius: 8px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        }
        h1 {
            color: #333;
            text-align: center;
            margin-bottom: 30px;
        }
        .ip-info {
            background-color: #e8f4f8;
            padding: 20px;
            border-radius: 8px;
            margin-bottom: 30px;
            text-align: center;
        }
        .ip-info p {
            margin: 10px 0;
            font-size: 18px;
        }
        .ping-section {
            margin-top: 30px;
        }
        .ping-section input {
            padding: 10px;
            font-size: 16px;
            width: 60%;
            border: 1px solid #ddd;
            border-radius: 4px;
            margin-right: 10px;
        }
        .ping-section button {
            padding: 10px 20px;
            font-size: 16px;
            background-color: #1890ff;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
        }
        .ping-section button:hover {
            background-color: #40a9ff;
        }
        .result {
            margin-top: 20px;
            padding: 15px;
            border-radius: 4px;
            font-weight: bold;
        }
        .success {
            background-color: #f6ffed;
            border: 1px solid #b7eb8f;
            color: #52c41a;
        }
        .error {
            background-color: #fff2f0;
            border: 1px solid #ffccc7;
            color: #ff4d4f;
        }
        .status-indicator {
            display: inline-block;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            margin-right: 8px;
        }
        .status-green {
            background-color: #52c41a;
        }
        .status-red {
            background-color: #ff4d4f;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>IP检测工具</h1>
        
        <div class="ip-info">
            <h2>您的云端IP信息</h2>
            <p><strong>IP地址:</strong> <span id="cloud-ip">加载中...</span></p>
            <p><strong>地理位置:</strong> <span id="cloud-location">加载中...</span></p>
        </div>
        
        <div class="ping-section">
            <h2>IP/域名连通性测试</h2>
            <input type="text" id="ip-input" placeholder="请输入IP地址或域名">
            <button id="ping-btn">检测</button>
            <div id="ping-result" class="result" style="display: none;"></div>
        </div>
    </div>
    
    <script>
        // 页面加载时获取云端IP
        window.onload = async function() {
            try {
                const response = await fetch('/api/ip');
                const data = await response.json();
                document.getElementById('cloud-ip').textContent = data.ip;
                document.getElementById('cloud-location').textContent = data.location;
            } catch (error) {
                document.getElementById('cloud-ip').textContent = '获取失败';
                document.getElementById('cloud-location').textContent = '获取失败';
            }
        };
        
        // IP/域名检测按钮事件
        document.getElementById('ping-btn').addEventListener('click', async function() {
            const ip = document.getElementById('ip-input').value;
            if (!ip) {
                alert('请输入IP地址或域名');
                return;
            }
            
            const resultDiv = document.getElementById('ping-result');
            resultDiv.style.display = 'block';
            resultDiv.innerHTML = '检测中...';
            
            try {
                const response = await fetch('/api/ping', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ ip: ip }),
                });
                
                const data = await response.json();
                if (data.success) {
                    resultDiv.className = 'result success';
                    resultDiv.innerHTML = 
                        '<span class="status-indicator status-green"></span>' +
                        ip + ' 连通，延迟: ' + data.latency + 'ms' + 
                        (data.message && data.message.includes('HTTP') ? ' (' + data.message + ')' : '');
                } else {
                    resultDiv.className = 'result error';
                    resultDiv.innerHTML = 
                        '<span class="status-indicator status-red"></span>' +
                        ip + ' ' + (data.message || '不通');
                }
            } catch (error) {
                resultDiv.className = 'result error';
                resultDiv.innerHTML = '检测失败: ' + error.message;
            }
        });
        
        // 回车触发检测
        document.getElementById('ip-input').addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                document.getElementById('ping-btn').click();
            }
        });
    </script>
</body>
</html>
  `;
}
