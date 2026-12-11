"""让测试直接跑源码树，无需先 pip install（已安装时源码树优先，保证测的是仓库里的代码）。"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src'))
