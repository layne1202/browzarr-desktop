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
import {
	IDENTITY_CONVERSION,
	UNIT_PRESETS,
	suggestConversionsForUnit,
	createCustomConversion,
	withSeawaterDensity,
} from '@/lib/unitConversion'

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
	const unitConversion = usePlotStore(s => s.unitConversion)
	const setUnitConversion = usePlotStore(s => s.setUnitConversion)
	const {useF16Textures, setUseF16Textures, setStatus, variable, units} = useGlobalStore(useShallow(s => ({
		useF16Textures: s.useF16Textures, setUseF16Textures: s.setUseF16Textures, setStatus: s.setStatus, variable: s.variable, units: s.units
	})))
	const [customScale, setCustomScale] = React.useState('1');
	const [customOffset, setCustomOffset] = React.useState('0');
	const [customUnit, setCustomUnit] = React.useState('');
	const [density, setDensity] = React.useState('1025');
	const suggestedUnits = React.useMemo(() => suggestConversionsForUnit(units?.[0], variable ?? undefined), [units, variable]);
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

			{/* Display-layer Unit Conversion (never mutates source NetCDF file) */}
			<div className='border-t border-border/60 pt-2 mt-1 space-y-1.5 text-[11px]'>
				<div className='flex items-center justify-between'>
					<span className='font-medium'>{zh ? '显示层单位换算' : 'Display Unit Conversion'}</span>
					{unitConversion.id !== 'none' && (
						<button type='button' onClick={() => setUnitConversion(IDENTITY_CONVERSION)} className='text-[10px] text-primary hover:underline cursor-pointer'>
							{zh ? '恢复原始' : 'Reset'}
						</button>
					)}
				</div>
				{suggestedUnits.length > 0 && (
					<div className='flex flex-wrap gap-1'>
						{suggestedUnits.map((u) => (
							<button
								key={u.id}
								type='button'
								onClick={() => setUnitConversion(u.densityRef ? withSeawaterDensity(u, Number(density) || 1025) : u)}
								className={`px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition-colors ${unitConversion.id === u.id ? 'bg-primary text-primary-foreground border-primary' : 'border-border bg-muted/40 hover:bg-muted'}`}
							>
								{u.label}
							</button>
						))}
					</div>
				)}
				<select
					value={unitConversion.id}
					onChange={(e) => {
						const id = e.target.value;
						if (id === 'none') { setUnitConversion(IDENTITY_CONVERSION); return; }
						if (id === 'custom') {
							setUnitConversion(createCustomConversion(Number(customScale) || 1, Number(customOffset) || 0, customUnit));
							return;
						}
						const p = UNIT_PRESETS.find((x) => x.id === id);
						if (p) setUnitConversion(p.densityRef ? withSeawaterDensity(p, Number(density) || 1025) : p);
					}}
					className='w-full h-7 rounded-md border border-input bg-background px-1.5 text-[11px]'
				>
					<option value='none'>{zh ? `原始单位${units?.[0] ? ` (${units[0]})` : ''}` : `Original${units?.[0] ? ` (${units[0]})` : ''}`}</option>
					{UNIT_PRESETS.map((p) => (
						<option key={p.id} value={p.id}>{zh ? p.labelZh : p.label}</option>
					))}
					<option value='custom'>{zh ? '自定义线性换算 (a·x + b)' : 'Custom (a·x + b)'}</option>
				</select>
				{unitConversion.densityRef !== undefined && (
					<label className='flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground'>
						<span>{zh ? '海水密度 ρ (kg/m³)' : 'Density ρ (kg/m³)'}</span>
						<input
							type='number' value={density}
							onChange={(e) => {
								setDensity(e.target.value);
								const d = Number(e.target.value);
								if (d > 900 && d < 1200) setUnitConversion(withSeawaterDensity(unitConversion, d));
							}}
							className='w-20 h-6 rounded border border-input bg-background px-1.5 font-mono text-right'
						/>
					</label>
				)}
				{unitConversion.id === 'custom' && (
					<div className='grid grid-cols-3 gap-1'>
						<input type='number' step='any' placeholder='a' value={customScale} onChange={(e) => { setCustomScale(e.target.value); setUnitConversion(createCustomConversion(Number(e.target.value) || 1, Number(customOffset) || 0, customUnit)); }} className='h-6 rounded border border-input bg-background px-1 font-mono text-[10.5px]' />
						<input type='number' step='any' placeholder='b' value={customOffset} onChange={(e) => { setCustomOffset(e.target.value); setUnitConversion(createCustomConversion(Number(customScale) || 1, Number(e.target.value) || 0, customUnit)); }} className='h-6 rounded border border-input bg-background px-1 font-mono text-[10.5px]' />
						<input type='text' placeholder={zh ? '单位' : 'unit'} value={customUnit} onChange={(e) => { setCustomUnit(e.target.value); setUnitConversion(createCustomConversion(Number(customScale) || 1, Number(customOffset) || 0, e.target.value)); }} className='h-6 rounded border border-input bg-background px-1 text-[10.5px]' />
					</div>
				)}
			</div>
			
			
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
