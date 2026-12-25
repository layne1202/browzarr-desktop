import React, {useRef} from 'react'
import { Button, Input } from '@/components/ui'
import { glslValidator } from '@/lib/glslValidator'
import { QuickTip } from '../widgets/QuickTip'
import { useErrorStore } from '@/stores/ErrorStore'
import { useShallow } from 'zustand/shallow'
import { usePlotStore } from '@/stores/PlotStore'
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { useGlobalStore } from '@/stores/GlobalStore'
import { compileShaderExpression } from '@/lib/shaderToJs'
import { useLanguageStore } from '@/lib/i18n'

const sharedFunctions = [
	'abs(x)', 'sqrt(x)', 'min(x, y)', 'max(x, y)', 
	'log(x)', 'log2(x)',  'exp(x)', 'exp2(x)', 
	'pow(x, y)', 'floor(x)', 'ceil(x)', 'fract(x)',
	'round(x)', 'clamp(x, a, b)'
]

const ColorAdjuster = () => {
	const zh = useLanguageStore(s => s.language === 'zh');
    const customShader = useRef('');
	const {setError, setCustomError} = useErrorStore(useShallow(s => ({
		setError: s.setError, setCustomError: s.setCustomError
	})))
	const colorScale = usePlotStore(s => s.colorScale)
	const {useF16Textures, setUseF16Textures, setStatus} = useGlobalStore(useShallow(s => ({
		useF16Textures: s.useF16Textures, setUseF16Textures: s.setUseF16Textures, setStatus: s.setStatus
	})))
	const handleShader = () =>{
		const shader = customShader.current
		const {ok, log} = glslValidator(shader)
		if (!ok){
			setError('glsl')
			if (!log) return;
			const thirdIdx = log.indexOf(":", log.indexOf(":", log.indexOf(":") + 1) + 1) // The error starts with the code location in the boilerplate. This starts after that 
			setCustomError(log.slice(thirdIdx+1, log.length-2))
			return
		} 
		if (shader.length == 0){
			usePlotStore.setState({colorScale:undefined});
			return;
		}
		const glslString = `${shader}`
		usePlotStore.setState({colorScale:glslString})
		useGlobalStore.setState({transferFunc: compileShaderExpression(glslString)})
	}
	return (
		<div className='grid gap-2'>
			{colorScale 
			? <p>{zh ? `当前表达式：${colorScale}` : `Current operation: ${colorScale}`}</p>
			: <p>{zh ? '对当前色标应用数值变换函数' : 'Apply an operation to the current plot'}</p>
			}
			<Input type='string' placeholder={zh ? '例如：abs(x)' : 'e.g; abs(x)'}
				onChange={e=>customShader.current = e.target.value}
			/>
			<div className='flex pt-2 '>
				<Button
				className='flex-grow'
					variant='pink'
					onClick={handleShader}
				>
					{zh ? '应用变换' : 'Apply Operation'}
				</Button>
				<Popover>
					<PopoverTrigger asChild>
						<Button variant='secondary'>
							<b>?</b>
						</Button>
					</PopoverTrigger>
					<PopoverContent>
						<p>{zh ? '除常规算术运算外，还支持以下内置函数：' : 'Along with general arithmetic operations. The following globals can also be used:'}</p>
						<ul className='grid grid-cols-2 !list-none bg-[var(--background-modal)] rounded-lg border-solid border-2'>
							{sharedFunctions.map((fn)=> (
								<li key={fn} className='font-mono '>{fn}</li>
							))}
						</ul>
						<p className='warn-box text-center'>{zh ? <>常量请务必使用<b>浮点数</b><br/><s>50</s> → <b>50.0</b></> : <>Always use <b>FLOAT</b> <br/><s>50</s> → <b>50.0</b></>}
						</p>
					</PopoverContent>
				</Popover>
			</div>
			<QuickTip message={
				zh ? (
				<div>
					默认使用 <span className='font-mono'>8-bit</span> 纹理以节省显存。<br/>
					切换为 <span className='font-mono'>16-bit</span> 可显著提升高动态范围数据的色阶细腻度。
				</div>
				) : (
				<div>
					By default, Browzarr uses <span className='font-mono'>8-bit</span> textures
					to save memory.<br/>
					Switching to <span className='font-mono'>16-bit</span> provides
					greater granularity for high variability datasets.
				</div>
				)
			}>
				<Button variant='pink'
					onClick={() =>{ setUseF16Textures(!useF16Textures); setStatus("Converting")}}
				>
					{zh ? <>切换为 <span className='font-mono'>{useF16Textures ? '8-bit' : '16-bit'}</span> 纹理</> : <>Use <span className='font-mono'>{useF16Textures ? '8-bit' : '16-bit'}</span> textures</>}
				</Button>
			</QuickTip>
			
			
		</div>
	)
}

export const functionInjector = (shader:string, colorScale: string | undefined) => {
	if (!colorScale) return shader;
	const functionText = `
		denorm(x);
		${colorScale}
		norm(x);
	`
	return shader.replace('//LOGIC' , functionText)
}



export default ColorAdjuster
